//! SIM card profile, plan inquiry, renewal tracking, scheduled renewal & Telegram reminders (`f50.card`).
//!
//! Each physical SIM is keyed by its ICCID (falling back to IMSI, then `"default"`). Profiles, renewal history and
//! automation schedules are stored in `<state>/assist/cards.json` (0600). Carrier plan queries and quick SMS actions
//! reuse `f50.sms send` and the shared `inbox` watcher; expiry reminders reuse `f50.sms push_notify`.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use f50_core::jobs::{JobCtx, JobSpec, JobState};
use f50_core::rpc::{Access, Field, Object, Rule};
use f50_core::time::{date, days_in_month, local_parts, parse_date, unix_now};
use f50_core::{Code, Error, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};
use tokio_util::sync::CancellationToken;

use crate::inbox::{Incoming, normalize};
use crate::{Inner, store};

const FILE: &str = "cards.json";
const REPLY_WAIT: u64 = 300;
const MAX_RENEWALS: usize = 50;
const SCHEDULER_EVERY: Duration = Duration::from_secs(60);
const MIN_VALID_UNIX: u64 = 1_700_000_000;

static EXPIRES_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(
        r"(?:有效期至|到期(?:时间|日期)?|失效(?:时间|日期)?|结束(?:时间|日期)?|截至|截止(?:至|日期)?|(?i-u:valid\s+until|expires?(?:\s+(?:on|at))?))\s*(?:为|是|：|:)?\s*(?:(20\d{2})[-年./](\d{1,2})[-月./](\d{1,2})|(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01]))",
    )
    .unwrap()
});

static PLAN_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(
        r"(?:当前(?:主)?套餐|在用(?:主)?套餐|套餐名称|主套餐|资费套餐|您(?:当前)?(?:使用的|办理的)?套餐|已订购(?:主)?套餐|(?i-u:current\s+plan|plan|package))\s*(?:为|是)?\s*(?:：|:)?\s*([^\n,，。；;！!]{2,60})",
    )
    .unwrap()
});

static SURFING_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"[^\n，。；;：:]{0,12}冲浪卡[^\n，。；;：:]{0,20}").unwrap()
});

static NUMBERED_PLAN_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?m)^\s*[1-9]\.\s*([^\n,，。；;【\[]+)").unwrap()
});

static ANNUAL_HINT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"一年卡|年包|年卡|12个月").unwrap()
});

static ANNUAL_AMT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?:一次性扣除(?:账户)?(?:金额|费用)?|扣费|资费|套餐费)\s*(\d+(?:\.\d+)?)\s*元|(\d+(?:\.\d+)?)\s*元\s*/\s*年|(\d+(?:\.\d+)?)\s*元档").unwrap()
});

static HALFYEAR_HINT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"半年卡|半年包|6个月").unwrap()
});

static QUARTER_HINT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"季卡|季包|3个月").unwrap()
});

static GENERIC_AMT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?:一次性扣除(?:账户)?(?:金额|费用)?|扣费|资费|套餐费)\s*(\d+(?:\.\d+)?)\s*元|(\d+(?:\.\d+)?)\s*元(?:档|/\s*(?:半年|季))?").unwrap()
});

static MONTHLY_AMT_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"【套餐月费】\s*(\d+(?:\.\d+)?)|(?:套餐)?月费(?:为|是)?[：:]?\s*(\d+(?:\.\d+)?)\s*元?|(\d+(?:\.\d+)?)\s*元\s*/\s*月").unwrap()
});

static RENEW_SMS_FWD_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r#"发送(?:短信)?\s*[「“"']?([A-Za-z0-9_#*+]{2,32})[」”"']?\s*(?:到|至)\s*(\+?\d{3,15})[^\n。；;]{0,16}(?:续约|续期|续费|续订)"#).unwrap()
});

static RENEW_SMS_REV_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r#"(?:向|至)\s*(\+?\d{3,15})\s*发送(?:短信)?\s*[「“"']?([A-Za-z0-9_#*+]{2,32})[」”"']?[^\n。；;]{0,16}(?:续约|续期|续费|续订)"#).unwrap()
});

static SMS_FWD_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r#"发送(?:短信)?\s*[「“"']?([A-Za-z0-9_#*+]{2,32})[」”"']?\s*(?:到|至)\s*(\+?\d{3,15})"#).unwrap()
});

static SMS_REV_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r#"(?:向|至)\s*(\+?\d{3,15})\s*发送(?:短信)?\s*[「“"']?([A-Za-z0-9_#*+]{2,32})[」”"']?"#).unwrap()
});

static GEN_DATA_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(\d+(?:\.\d+)?\s*(?:TB|GB|MB|T|G|M))\s*(?:国内)?通用流量").unwrap()
});

static EXC_DATA_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?:区域专属|区域|定向|专属)流量\s*(\d+(?:\.\d+)?\s*(?:TB|GB|MB|T|G|M))|(\d+(?:\.\d+)?\s*(?:TB|GB|MB|T|G|M))\s*(?:区域专属|区域|定向|专属)流量").unwrap()
});

static URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?i-u:https?://[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+)").unwrap()
});

const PROFILE_FIELDS: &[Field] = &[
    Field::opt("card_key", Rule::Word { re: r"[A-Za-z0-9_-]{1,32}", max: 32 }),
    Field::opt("alias", Rule::Text { max_bytes: 120, max_chars: 60 }),
    Field::opt("preset", Rule::Word { re: r"|[a-z0-9_]{1,32}", max: 32 }),
    Field::opt("activated_at", Rule::Word { re: r"|\d{4}-\d{2}-\d{2}", max: 10 }),
    Field::opt("plan_name", Rule::Text { max_bytes: 160, max_chars: 80 }),
    Field::opt("plan_price", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt(
        "billing_cycle",
        Rule::Word { re: r"|none|monthly|quarterly|halfyearly|yearly|custom_days|custom", max: 16 },
    ),
    Field::opt("cycle_days", Rule::Int { min: 0, max: 3650 }),
    Field::opt("expires_at", Rule::Word { re: r"|\d{4}-\d{2}-\d{2}", max: 10 }),
    Field::opt("remind_days", Rule::Int { min: 0, max: 365 }),
    Field::opt("plan_sms_number", Rule::Word { re: r"|\+?[0-9]{3,20}", max: 21 }),
    Field::opt("plan_sms_code", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt("renew_url", Rule::Text { max_bytes: 512, max_chars: 512 }),
    Field::opt("renew_note", Rule::Body { max_chars: 1000 }),
    Field::opt("renew_sms_number", Rule::Word { re: r"|\+?[0-9]{3,20}", max: 21 }),
    Field::opt("renew_sms_code", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt("bound_imei", Rule::Word { re: r"|[0-9]{15}", max: 15 }),
    Field::opt("auto_apply_imei", Rule::Bool),
    Field::opt("sa_sms_supported", Rule::Enum(&["auto", "yes", "no"])),
    Field::opt("sa_sms_reason", Rule::Text { max_bytes: 240, max_chars: 120 }),
    Field::opt("notes", Rule::Body { max_chars: 1000 }),
];

const SCHEDULE_FIELDS: &[Field] = &[
    Field::opt("card_key", Rule::Word { re: r"[A-Za-z0-9_-]{1,32}", max: 32 }),
    Field::opt("tg_remind", Rule::Bool),
    Field::opt("remind_days", Rule::Int { min: 0, max: 365 }),
    Field::opt("remind_repeat", Rule::Enum(&["once", "daily"])),
    Field::opt("remind_time", Rule::Word { re: r"([01][0-9]|2[0-3]):[0-5][0-9]", max: 5 }),
    Field::opt("auto_renew", Rule::Bool),
    Field::opt("auto_renew_trigger", Rule::Enum(&["before_expiry", "monthly_day", "fixed_date"])),
    Field::opt("auto_renew_days_before", Rule::Int { min: 0, max: 60 }),
    Field::opt("auto_renew_day", Rule::Int { min: 1, max: 31 }),
    Field::opt("auto_renew_date", Rule::Word { re: r"|\d{4}-\d{2}-\d{2}", max: 10 }),
    Field::opt("auto_renew_time", Rule::Word { re: r"([01][0-9]|2[0-3]):[0-5][0-9]", max: 5 }),
    Field::opt("auto_renew_sms_window", Rule::Bool),
    Field::opt("auto_renew_notify_tg", Rule::Bool),
    Field::opt("renew_sms_number", Rule::Word { re: r"|\+?[0-9]{3,20}", max: 21 }),
    Field::opt("renew_sms_code", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt("renew_url", Rule::Text { max_bytes: 512, max_chars: 512 }),
    Field::opt("renew_note", Rule::Body { max_chars: 1000 }),
];

const QUERY_PLAN_FIELDS: &[Field] = &[
    Field::opt("number", Rule::Word { re: r"|\+?[0-9]{3,20}", max: 21 }),
    Field::opt("code", Rule::Text { max_bytes: 80, max_chars: 40 }),
];

const COMMAND_FIELDS: &[Field] = &[
    Field::req("number", Rule::Word { re: r"\+?[0-9]{3,20}", max: 21 }),
    Field::req("code", Rule::Text { max_bytes: 120, max_chars: 60 }),
    Field::opt("label", Rule::Text { max_bytes: 80, max_chars: 40 }),
];

const RENEWAL_ADD_FIELDS: &[Field] = &[
    Field::opt("card_key", Rule::Word { re: r"[A-Za-z0-9_-]{1,32}", max: 32 }),
    Field::req("date", Rule::Word { re: r"\d{4}-\d{2}-\d{2}", max: 10 }),
    Field::opt("amount", Rule::Text { max_bytes: 40, max_chars: 20 }),
    Field::opt("new_expires_at", Rule::Word { re: r"|\d{4}-\d{2}-\d{2}", max: 10 }),
    Field::opt("method", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt("note", Rule::Text { max_bytes: 240, max_chars: 120 }),
];

const RENEWAL_DEL_FIELDS: &[Field] = &[
    Field::opt("card_key", Rule::Word { re: r"[A-Za-z0-9_-]{1,32}", max: 32 }),
    Field::req("id", Rule::Word { re: r"[A-Za-z0-9_-]{1,32}", max: 32 }),
];

const SMS_WINDOW_FIELDS: &[Field] = &[
    Field::opt("hold_seconds", Rule::Int { min: 5, max: 300 }),
    Field::opt("number", Rule::Word { re: r"|\+?[0-9]{3,20}", max: 21 }),
    Field::opt("code", Rule::Body { max_chars: 1000 }),
    Field::opt("label", Rule::Text { max_bytes: 80, max_chars: 40 }),
    Field::opt("wait_reply", Rule::Bool),
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct State {
    pub active_key: Option<String>,
    pub cards: BTreeMap<String, CardRecord>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct CardRecord {
    pub first_seen_at: u64,
    pub profile: CardProfile,
    pub schedule: RenewalSchedule,
    pub plan_reply: Option<PlanReply>,
    pub plan_asked_at: Option<u64>,
    pub plan_asked_to: Option<String>,
    pub plan_error: Option<String>,
    pub plan_send_job: Option<String>,
    pub last_command: Option<CommandRecord>,
    pub last_reply: Option<ReplyRecord>,
    pub renewals: Vec<RenewalEntry>,
    #[serde(skip)]
    pub sms_scanned_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct CardProfile {
    pub alias: String,
    pub preset: String,
    pub activated_at: String,
    pub plan_name: String,
    pub plan_price: String,
    pub billing_cycle: String,
    pub cycle_days: u32,
    pub expires_at: String,
    pub remind_days: u32,
    pub plan_sms_number: String,
    pub plan_sms_code: String,
    pub renew_url: String,
    pub renew_note: String,
    pub renew_sms_number: String,
    pub renew_sms_code: String,
    pub bound_imei: String,
    pub auto_apply_imei: bool,
    pub sa_sms_supported: Option<bool>,
    pub sa_sms_reason: String,
    pub notes: String,
}

impl Default for CardProfile {
    fn default() -> Self {
        Self {
            alias: String::new(),
            preset: String::new(),
            activated_at: String::new(),
            plan_name: String::new(),
            plan_price: String::new(),
            billing_cycle: "monthly".into(),
            cycle_days: 0,
            expires_at: String::new(),
            remind_days: 15,
            plan_sms_number: String::new(),
            plan_sms_code: String::new(),
            renew_url: String::new(),
            renew_note: String::new(),
            renew_sms_number: String::new(),
            renew_sms_code: String::new(),
            bound_imei: String::new(),
            auto_apply_imei: true,
            sa_sms_supported: None,
            sa_sms_reason: String::new(),
            notes: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct RenewalSchedule {
    pub tg_remind: bool,
    pub remind_repeat: String,
    pub remind_time: String,
    pub last_remind_date: Option<String>,
    pub last_remind_at: Option<u64>,
    pub last_remind_error: Option<String>,
    pub auto_renew: bool,
    pub auto_renew_trigger: String,
    pub auto_renew_days_before: u32,
    pub auto_renew_day: u32,
    pub auto_renew_date: String,
    pub auto_renew_time: String,
    pub auto_renew_sms_window: bool,
    pub auto_renew_notify_tg: bool,
    pub last_auto_renew_period: Option<String>,
    pub last_auto_renew_at: Option<u64>,
    pub last_auto_renew_ok: Option<bool>,
    pub last_auto_renew_error: Option<String>,
}

impl Default for RenewalSchedule {
    fn default() -> Self {
        Self {
            tg_remind: false,
            remind_repeat: "once".into(),
            remind_time: "09:00".into(),
            last_remind_date: None,
            last_remind_at: None,
            last_remind_error: None,
            auto_renew: false,
            auto_renew_trigger: "before_expiry".into(),
            auto_renew_days_before: 1,
            auto_renew_day: 1,
            auto_renew_date: String::new(),
            auto_renew_time: "09:00".into(),
            auto_renew_sms_window: true,
            auto_renew_notify_tg: true,
            last_auto_renew_period: None,
            last_auto_renew_at: None,
            last_auto_renew_ok: None,
            last_auto_renew_error: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub(crate) struct DetectedCommand {
    pub label: String,
    pub number: String,
    pub code: String,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct PlanReply {
    pub at: u64,
    pub peer: String,
    pub text: String,
    pub detected_plan: Option<String>,
    pub detected_expires_at: Option<String>,
    pub detected_price: Option<String>,
    pub detected_cycle: Option<String>,
    pub detected_renew_sms_number: Option<String>,
    pub detected_renew_sms_code: Option<String>,
    pub detected_url: Option<String>,
    pub detected_resources: Vec<String>,
    pub detected_commands: Vec<DetectedCommand>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct CommandRecord {
    pub send_job: Option<String>,
    pub error: Option<String>,
    pub label: String,
    pub number: String,
    pub code: String,
    pub at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct ReplyRecord {
    pub peer: String,
    pub text: String,
    pub at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct RenewalEntry {
    pub id: String,
    pub date: String,
    pub amount: String,
    pub new_expires_at: String,
    pub method: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
struct CarrierMeta {
    code: &'static str,
    name: String,
    is_iot: bool,
    iccid_year: Option<u16>,
    plan_sms_number: &'static str,
    plan_sms_code: &'static str,
}

impl State {
    pub fn load(dir: &Path) -> Self {
        store::load(dir, FILE)
    }
}

fn detect_carrier(iccid: Option<&str>, imsi: Option<&str>, operator: Option<&str>) -> CarrierMeta {
    let iccid_s = iccid.unwrap_or("").trim();
    let imsi_s = imsi.unwrap_or("").trim();

    let mut code = "unknown";
    let mut name = "Unknown".to_owned();
    let mut is_iot = false;
    let mut plan_sms_number = "";
    let mut plan_sms_code = "";

    if iccid_s.starts_with("898600")
        || iccid_s.starts_with("898602")
        || iccid_s.starts_with("898604")
        || iccid_s.starts_with("898607")
        || iccid_s.starts_with("898608")
        || imsi_s.starts_with("46000")
        || imsi_s.starts_with("46002")
        || imsi_s.starts_with("46004")
        || imsi_s.starts_with("46007")
        || imsi_s.starts_with("46008")
    {
        code = "cmcc";
        name = "中国移动".into();
        is_iot = iccid_s.starts_with("898604") || imsi_s.starts_with("46004");
        plan_sms_number = "10086";
        plan_sms_code = "CXTC";
    } else if iccid_s.starts_with("898601")
        || iccid_s.starts_with("898606")
        || iccid_s.starts_with("898609")
        || imsi_s.starts_with("46001")
        || imsi_s.starts_with("46006")
        || imsi_s.starts_with("46009")
    {
        code = "cucc";
        name = "中国联通".into();
        is_iot = iccid_s.starts_with("898606") || imsi_s.starts_with("46006");
        plan_sms_number = "10010";
        plan_sms_code = "CXTC";
    } else if iccid_s.starts_with("898603")
        || iccid_s.starts_with("898605")
        || iccid_s.starts_with("898611")
        || imsi_s.starts_with("46003")
        || imsi_s.starts_with("46005")
        || imsi_s.starts_with("46011")
    {
        code = "ctcc";
        name = "中国电信".into();
        is_iot = iccid_s.starts_with("898611");
        plan_sms_number = "10001";
        plan_sms_code = "108";
    } else if iccid_s.starts_with("898615") || imsi_s.starts_with("46015") {
        code = "cbn";
        name = "中国广电".into();
        plan_sms_number = "10099";
        plan_sms_code = "CXTC";
    } else if let Some(op) = operator.map(str::trim).filter(|s| !s.is_empty()) {
        name = op.to_owned();
    }

    // China carrier ICCIDs commonly encode a 2-digit manufacturing year at index 10..12.
    let iccid_year = if iccid_s.starts_with("8986") && iccid_s.len() >= 12 {
        iccid_s[10..12].parse::<u16>().ok().filter(|y| (15..=35).contains(y)).map(|y| 2000 + y)
    } else {
        None
    };

    CarrierMeta { code, name, is_iot, iccid_year, plan_sms_number, plan_sms_code }
}

#[derive(Debug, Clone, Default)]
struct ParsedPlan {
    plan: Option<String>,
    expires_at: Option<String>,
    price: Option<String>,
    cycle: Option<String>,
    renew_sms_number: Option<String>,
    renew_sms_code: Option<String>,
    url: Option<String>,
    resources: Vec<String>,
    commands: Vec<DetectedCommand>,
}

impl ParsedPlan {
    fn into_reply(self, at: u64, peer: String, text: String) -> PlanReply {
        PlanReply {
            at,
            peer,
            text,
            detected_plan: self.plan,
            detected_expires_at: self.expires_at,
            detected_price: self.price,
            detected_cycle: self.cycle,
            detected_renew_sms_number: self.renew_sms_number,
            detected_renew_sms_code: self.renew_sms_code,
            detected_url: self.url,
            detected_resources: self.resources,
            detected_commands: self.commands,
        }
    }
}

fn trim_chars_cap(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_owned();
    }
    let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn extract_amount<'a>(re: &Regex, text: &'a str) -> Option<&'a str> {
    let caps = re.captures(text)?;
    (1..caps.len()).find_map(|i| caps.get(i).map(|m| m.as_str()))
}

fn infer_cmd_label(clause: &str, code: &str) -> String {
    if clause.contains("机卡分离") {
        "机卡分离恢复".to_owned()
    } else if clause.contains("流量用尽") || (clause.contains("暂停") && clause.contains("上网")) {
        "解除流量断网".to_owned()
    } else if clause.contains("解锁") {
        "解锁网络".to_owned()
    } else if clause.contains("恢复") {
        "恢复服务".to_owned()
    } else if clause.contains("解除") {
        "解除限制".to_owned()
    } else {
        code.to_owned()
    }
}

fn parse_plan_sms(text: &str) -> ParsedPlan {
    let mut numbered: Vec<String> = Vec::new();
    for cap in NUMBERED_PLAN_RE.captures_iter(text) {
        if let Some(m) = cap.get(1) {
            let item = m.as_str().trim().trim_end_matches(['"', '\'', '」', '”', '：', ':']);
            if item.chars().count() >= 2
                && item.chars().any(|c| !c.is_ascii_digit() && c != '.')
                && !numbered.iter().any(|x| x == item)
            {
                numbered.push(item.to_owned());
                if numbered.len() == 2 {
                    break;
                }
            }
        }
    }

    let plan = if !numbered.is_empty() {
        Some(trim_chars_cap(&numbered.join(" / "), 60))
    } else {
        PLAN_NAME_RE
            .captures(text)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().trim_end_matches(['"', '\'', '」', '”']).to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| SURFING_RE.find(text).map(|m| m.as_str().trim().to_owned()))
    };

    let expires_at = EXPIRES_RE.captures(text).and_then(|c| {
        let (ys, ms, ds) = match (c.get(1), c.get(2), c.get(3)) {
            (Some(y), Some(m), Some(d)) => (y.as_str(), m.as_str(), d.as_str()),
            _ => (c.get(4)?.as_str(), c.get(5)?.as_str(), c.get(6)?.as_str()),
        };
        let y: i64 = ys.parse().ok()?;
        let m: u32 = ms.parse().ok()?;
        let d: u32 = ds.parse().ok()?;
        ((1..=12).contains(&m) && d >= 1 && d <= days_in_month(y, m)).then(|| format!("{y:04}-{m:02}-{d:02}"))
    });

    let (price, cycle) = if ANNUAL_HINT_RE.is_match(text)
        && let Some(amt) = extract_amount(&ANNUAL_AMT_RE, text)
    {
        (Some(format!("{amt}元/年")), Some("yearly".to_owned()))
    } else if HALFYEAR_HINT_RE.is_match(text)
        && let Some(amt) = extract_amount(&GENERIC_AMT_RE, text)
    {
        (Some(format!("{amt}元/半年")), Some("halfyearly".to_owned()))
    } else if QUARTER_HINT_RE.is_match(text)
        && let Some(amt) = extract_amount(&GENERIC_AMT_RE, text)
    {
        (Some(format!("{amt}元/季")), Some("quarterly".to_owned()))
    } else if let Some(amt) = extract_amount(&MONTHLY_AMT_RE, text) {
        (Some(format!("{amt}元/月")), Some("monthly".to_owned()))
    } else {
        (None, None)
    };

    let (renew_sms_number, renew_sms_code) = if let Some(c) = RENEW_SMS_FWD_RE.captures(text) {
        (Some(c[2].to_owned()), Some(c[1].to_owned()))
    } else if let Some(c) = RENEW_SMS_REV_RE.captures(text) {
        (Some(c[1].to_owned()), Some(c[2].to_owned()))
    } else {
        (None, None)
    };

    let mut commands: Vec<DetectedCommand> = Vec::new();
    for clause in text.split(['\n', '。', '；', ';']) {
        if clause.contains("退订") || clause.contains("取消") {
            continue;
        }
        let pairs: Vec<(String, String)> = SMS_FWD_RE
            .captures_iter(clause)
            .map(|c| (c[2].to_owned(), c[1].to_owned()))
            .chain(SMS_REV_RE.captures_iter(clause).map(|c| (c[1].to_owned(), c[2].to_owned())))
            .collect();
        for (num, code) in pairs {
            if renew_sms_code.as_deref() == Some(code.as_str()) && renew_sms_number.as_deref() == Some(num.as_str()) {
                continue;
            }
            if commands.iter().any(|x| x.number == num && x.code == code) {
                continue;
            }
            commands.push(DetectedCommand {
                label: infer_cmd_label(clause, &code),
                number: num,
                code,
                sensitive: true,
            });
            if commands.len() >= 6 {
                break;
            }
        }
        if commands.len() >= 6 {
            break;
        }
    }

    let mut resources: Vec<String> = Vec::new();
    if let Some(c) = GEN_DATA_RE.captures(text) {
        let amt: String = c[1].chars().filter(|ch| !ch.is_whitespace()).collect();
        let entry = format!("{amt} 通用");
        if !resources.contains(&entry) {
            resources.push(entry);
        }
    }
    for c in EXC_DATA_RE.captures_iter(text) {
        let raw_amt = c.get(1).or_else(|| c.get(2)).map(|m| m.as_str()).unwrap_or_default();
        if raw_amt.is_empty() {
            continue;
        }
        let amt: String = raw_amt.chars().filter(|ch| !ch.is_whitespace()).collect();
        let full = c.get(0).map(|m| m.as_str()).unwrap_or_default();
        let kind = if full.contains("区域") {
            "区域专属"
        } else if full.contains("定向") {
            "定向"
        } else {
            "专属"
        };
        let entry = format!("{amt} {kind}");
        if !resources.contains(&entry) {
            resources.push(entry);
        }
        if resources.len() >= 3 {
            break;
        }
    }

    let url = URL_RE
        .find_iter(text)
        .filter_map(|m| {
            let trimmed = m.as_str().trim_end_matches(['.', ',', ';', ')', ']', '，', '。', '；', '）']);
            validate_renew_url(trimmed).ok()
        })
        .find(|s| !s.is_empty());

    ParsedPlan { plan, expires_at, price, cycle, renew_sms_number, renew_sms_code, url, resources, commands }
}

fn richness_score(r: &PlanReply) -> u8 {
    u8::from(r.detected_plan.is_some())
        + 2 * u8::from(r.detected_price.is_some())
        + 2 * u8::from(r.detected_renew_sms_code.is_some())
        + 2 * u8::from(!r.detected_commands.is_empty())
        + u8::from(!r.detected_resources.is_empty())
}

fn is_rich_plan(r: &PlanReply) -> bool {
    richness_score(r) >= 1
}

fn merge_plan_reply(existing: Option<&PlanReply>, mut incoming: PlanReply) -> PlanReply {
    let Some(prev) = existing else {
        return incoming;
    };
    if richness_score(&incoming) <= 1 && incoming.detected_expires_at.is_some() && richness_score(prev) >= 3 {
        let mut merged = prev.clone();
        merged.detected_expires_at = incoming.detected_expires_at;
        return merged;
    }
    if incoming.detected_expires_at.is_none() {
        incoming.detected_expires_at.clone_from(&prev.detected_expires_at);
    }
    incoming
}

fn apply_parsed_to_profile(profile: &mut CardProfile, parsed: &PlanReply, overwrite: bool) -> bool {
    let mut changed = false;
    if let Some(v) = parsed.detected_plan.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.plan_name.is_empty())
        && profile.plan_name != v
    {
        profile.plan_name = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_price.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.plan_price.is_empty())
        && profile.plan_price != v
    {
        profile.plan_price = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_cycle.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.billing_cycle.is_empty() || profile.billing_cycle == "monthly")
        && profile.billing_cycle != v
    {
        profile.billing_cycle = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_expires_at.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.expires_at.is_empty())
        && profile.expires_at != v
    {
        profile.expires_at = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_renew_sms_number.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.renew_sms_number.is_empty())
        && profile.renew_sms_number != v
    {
        profile.renew_sms_number = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_renew_sms_code.as_deref().filter(|s| !s.is_empty())
        && (overwrite || profile.renew_sms_code.is_empty())
        && profile.renew_sms_code != v
    {
        profile.renew_sms_code = v.to_owned();
        changed = true;
    }
    if let Some(v) = parsed.detected_url.as_deref().filter(|s| !s.is_empty())
        && profile.renew_url.is_empty()
    {
        profile.renew_url = v.to_owned();
        changed = true;
    }
    changed
}

fn is_carrier_short_code(peer: &str) -> bool {
    let n = normalize(peer);
    ["10086", "10010", "10001", "10099"].iter().any(|&c| n == c || n.starts_with(c))
}

fn text_looks_like_plan(text: &str) -> bool {
    text.contains("套餐")
        || text.contains("冲浪卡")
        || text.contains("已订")
        || text.contains("资费")
        || text.contains("有效期至")
        || text.contains("续约")
        || text.to_ascii_lowercase().contains("plan")
}

/// Inspects an incoming SMS from `inbox::run`; captures carrier plan replies and recent command replies.
pub(crate) async fn offer(inner: &Inner, msg: &Incoming) -> bool {
    let peer_norm = normalize(&msg.peer);
    let now = unix_now();
    let mut consumed = false;

    let mut state = inner.card.lock().await;
    let next = {
        let mut st = state.clone();
        let Some(key) = st.active_key.clone() else {
            return false;
        };
        let Some(rec) = st.cards.get_mut(&key) else {
            return false;
        };

        let waiting_plan = rec.plan_error.is_none()
            && rec.plan_asked_at.is_some_and(|t| msg.pooled >= t && now.saturating_sub(t) < REPLY_WAIT)
            && rec.plan_asked_to.as_deref().is_some_and(|to| {
                let to_n = normalize(to);
                peer_norm == to_n || peer_norm.starts_with(&to_n)
            });
        let waiting_cmd = rec.last_command.as_ref().is_some_and(|c| {
            c.error.is_none() && msg.pooled >= c.at && now.saturating_sub(c.at) < REPLY_WAIT && {
                let cn = normalize(&c.number);
                peer_norm == cn || peer_norm.starts_with(&cn)
            }
        });
        let known_peer = is_carrier_short_code(&peer_norm)
            || (!rec.profile.plan_sms_number.is_empty() && normalize(&rec.profile.plan_sms_number) == peer_norm)
            || (!rec.profile.renew_sms_number.is_empty() && normalize(&rec.profile.renew_sms_number) == peer_norm);
        let looks_like_plan = known_peer && text_looks_like_plan(&msg.text);

        if !waiting_plan && !waiting_cmd && !looks_like_plan {
            return false;
        }

        if waiting_cmd {
            rec.last_reply = Some(ReplyRecord { peer: msg.peer.clone(), text: msg.text.clone(), at: msg.pooled });
        }
        if waiting_plan || looks_like_plan {
            let parsed = parse_plan_sms(&msg.text).into_reply(msg.pooled, msg.peer.clone(), msg.text.clone());
            let merged = merge_plan_reply(rec.plan_reply.as_ref(), parsed);
            let _ = apply_parsed_to_profile(&mut rec.profile, &merged, waiting_plan);
            rec.plan_reply = Some(merged);
            if waiting_plan {
                consumed = true;
            }
        }
        st
    };

    if let Err(e) = store::save(&inner.dir, FILE, &next).await {
        tracing::warn!(error = %e, "card state not saved");
    } else {
        *state = next;
    }
    consumed
}

async fn scan_inbox_for_plan(inner: &Inner, key: &str, overwrite: bool) -> Option<CardRecord> {
    let now = unix_now();
    let (plan_num, renew_num) = {
        let mut state = inner.card.lock().await;
        let entry = state.cards.get_mut(key)?;
        entry.sms_scanned_at = Some(now);
        (entry.profile.plan_sms_number.clone(), entry.profile.renew_sms_number.clone())
    };

    let convs = inner.call("f50.sms", "list", json!({ "page": 1, "per_page": 20 })).await.ok()?;
    let peers: Vec<String> = convs["conversations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c["peer"].as_str().map(str::to_owned))
        .filter(|peer| {
            let pn = normalize(peer);
            is_carrier_short_code(&pn)
                || (!plan_num.is_empty() && pn == normalize(&plan_num))
                || (!renew_num.is_empty() && pn == normalize(&renew_num))
        })
        .take(3)
        .collect();

    if peers.is_empty() {
        return None;
    }

    let mut best_rich: Option<(u64, PlanReply)> = None;
    let mut best_exp: Option<(u64, String)> = None;

    for peer in peers {
        let Ok(thread) = inner.call("f50.sms", "list", json!({ "peer": peer, "page": 1, "per_page": 15 })).await else {
            continue;
        };
        let mut msgs: Vec<(u64, u64, String, String)> = thread["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["dir"] == "in")
            .filter_map(|m| {
                Some((
                    m["pooled"].as_u64().unwrap_or(0),
                    m["id"].as_u64().unwrap_or(0),
                    m["peer"].as_str()?.to_owned(),
                    m["text"].as_str()?.to_owned(),
                ))
            })
            .collect();
        msgs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

        for (at, _id, msg_peer, text) in msgs {
            if !text_looks_like_plan(&text) {
                continue;
            }
            let reply = parse_plan_sms(&text).into_reply(at, msg_peer, text);
            if best_exp.as_ref().is_none_or(|(t, _)| at > *t)
                && let Some(exp) = reply.detected_expires_at.clone()
            {
                best_exp = Some((at, exp));
            }
            if is_rich_plan(&reply)
                && best_rich
                    .as_ref()
                    .is_none_or(|(t, prev)| (richness_score(&reply) >= 3, at) > (richness_score(prev) >= 3, *t))
            {
                best_rich = Some((at, reply));
            }
        }
    }

    let mut chosen = match (best_rich, best_exp) {
        (Some((_, mut r)), Some((_, exp))) => {
            if r.detected_expires_at.is_none() {
                r.detected_expires_at = Some(exp);
            }
            r
        }
        (Some((_, r)), None) => r,
        (None, Some((at, exp))) => PlanReply { at, detected_expires_at: Some(exp), ..PlanReply::default() },
        (None, None) => return None,
    };

    let mut state = inner.card.lock().await;
    let next = {
        let mut st = state.clone();
        let entry = st.cards.get_mut(key)?;
        chosen = merge_plan_reply(entry.plan_reply.as_ref(), chosen);
        let profile_changed = apply_parsed_to_profile(&mut entry.profile, &chosen, overwrite);
        let reply_changed = entry.plan_reply.as_ref().is_none_or(|prev| {
            prev.at != chosen.at || prev.text != chosen.text || prev.detected_expires_at != chosen.detected_expires_at
        });
        if reply_changed {
            entry.plan_reply = Some(chosen);
        }
        if !profile_changed && !reply_changed {
            return Some(entry.clone());
        }
        st
    };

    if store::save(&inner.dir, FILE, &next).await.is_ok() {
        *state = next;
    }
    state.cards.get(key).cloned()
}

fn validate_renew_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .ok_or_else(|| Error::field(Code::BadValue, "renew_url", "renew_url must start with http:// or https://"))?;
    if rest.is_empty() || rest.starts_with('/') || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(Error::field(Code::BadValue, "renew_url", "renew_url must be a valid http(s) URL"));
    }
    Ok(trimmed.to_owned())
}

fn migrate_default(st: &mut State, key: &str, real_id: bool) -> bool {
    if !real_id || key == "default" || st.cards.contains_key(key) {
        return false;
    }
    let Some(mut rec) = st.cards.remove("default") else {
        return false;
    };
    if rec.first_seen_at == 0 {
        rec.first_seen_at = unix_now();
    }
    st.cards.insert(key.to_owned(), rec);
    true
}

async fn resolve_identity(inner: &Inner) -> (String, bool, Value, CarrierMeta) {
    let ident_reply = inner.call("f50.modem", "identity", json!({})).await.unwrap_or(Value::Null);
    let iccid = ident_reply["ident"]["iccid"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let imsi = ident_reply["ident"]["imsi"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let real_id = iccid.is_some() || imsi.is_some();
    let key = iccid.or(imsi).unwrap_or("default").to_owned();
    let mut carrier = detect_carrier(iccid, imsi, None);
    if carrier.code == "unknown"
        && let Ok(status) = inner.call("f50.modem", "status", json!({})).await
    {
        carrier = detect_carrier(iccid, imsi, status["operator"].as_str());
    }
    (key, real_id, ident_reply, carrier)
}

async fn is_telegram_ready(inner: &Inner) -> bool {
    let Ok(v) = inner.call("f50.sms", "push", json!({})).await else { return false };
    v["token_set"].as_bool() == Some(true) && v["chat_id"].as_str().is_some_and(|s| !s.trim().is_empty())
}

async fn sms_path_unavailable(inner: &Inner) -> bool {
    let Ok(v) = inner.call("f50.sms", "list", json!({ "page": 1, "per_page": 1 })).await else {
        return false;
    };
    v["transport"]["ready"].as_bool() == Some(false)
}

async fn ensure_record(inner: &Inner, key: &str, real_id: bool) -> CardRecord {
    let now = unix_now();
    let mut state = inner.card.lock().await;
    let (changed, next, rec) = {
        let mut st = state.clone();
        let mut dirty = migrate_default(&mut st, key, real_id);
        if st.active_key.as_deref() != Some(key) {
            st.active_key = Some(key.to_owned());
            dirty = true;
        }
        let rec = st.cards.entry(key.to_owned()).or_insert_with(|| {
            dirty = true;
            CardRecord { first_seen_at: now, ..CardRecord::default() }
        });
        if rec.first_seen_at == 0 {
            rec.first_seen_at = now;
            dirty = true;
        }
        let cloned = rec.clone();
        (dirty, st, cloned)
    };
    if changed {
        if let Err(e) = store::save(&inner.dir, FILE, &next).await {
            tracing::warn!(error = %e, "card state not saved");
        } else {
            *state = next;
        }
    }
    rec
}

async fn queue_sms(inner: &Inner, number: &str, text: &str) -> Result<String> {
    let sent = inner.call("f50.sms", "send", json!({ "number": number, "text": text })).await?;
    sent["job"].as_str().map(str::to_owned).ok_or_else(|| Error::failed("SMS send did not return a job"))
}

// Once queued, a failed history write must not invite a second billable send.
async fn save_send_state(inner: &Inner, state: &State) {
    if let Err(e) = store::save(&inner.dir, FILE, state).await {
        tracing::warn!(error = %e, "card SMS state not saved");
    }
}

fn settle_send(inner: &Inner, job: &mut Option<String>, error: &mut Option<String>) -> bool {
    let Some(id) = job.as_deref() else { return false };
    *error = match inner.jobs.status(id) {
        Ok(status) if status.state == JobState::Running => return false,
        Ok(status) if status.state == JobState::Done => None,
        Ok(status) => Some(status.error.map_or_else(|| "SMS send interrupted".to_owned(), |e| e.message)),
        Err(_) => Some("SMS send result unavailable".to_owned()),
    };
    *job = None;
    true
}

pub(crate) async fn settle_sends(inner: &Inner) {
    let mut state = inner.card.lock().await;
    let mut changed = false;
    for card in state.cards.values_mut() {
        changed |= settle_send(inner, &mut card.plan_send_job, &mut card.plan_error);
        if let Some(cmd) = &mut card.last_command {
            changed |= settle_send(inner, &mut cmd.send_job, &mut cmd.error);
        }
    }
    if changed {
        save_send_state(inner, &state).await;
    }
}

fn plan_pending(rec: &CardRecord, now: u64) -> bool {
    rec.plan_error.is_none()
        && rec
            .plan_asked_at
            .is_some_and(|t| now.saturating_sub(t) < REPLY_WAIT && rec.plan_reply.as_ref().is_none_or(|r| r.at < t))
}

fn card_view(
    key: &str,
    real_id: bool,
    rec: &CardRecord,
    carrier: &CarrierMeta,
    ident_reply: &Value,
    telegram_ready: bool,
    now: u64,
) -> Value {
    json!({
        "card_key": key,
        "identity_ready": real_id,
        "slot": ident_reply["slot"],
        "iccid": ident_reply["ident"]["iccid"],
        "imsi": ident_reply["ident"]["imsi"],
        "imei": ident_reply["ident"]["imei"],
        "msisdn": ident_reply["msisdn"],
        "msisdn_src": ident_reply["msisdn_src"],
        "carrier": carrier,
        "first_seen_at": rec.first_seen_at,
        "profile": rec.profile,
        "schedule": rec.schedule,
        "telegram_ready": telegram_ready,
        "plan": {
            "reply": rec.plan_reply,
            "asked_at": rec.plan_asked_at,
            "pending": plan_pending(rec, now),
            "error": rec.plan_error,
            "send_job": rec.plan_send_job,
        },
        "last_command": rec.last_command,
        "last_reply": rec.last_reply,
        "renewals": rec.renewals,
    })
}

pub(crate) fn parse_hhmm(s: &str) -> u32 {
    let Some((h, m)) = s.split_once(':') else { return 9 * 60 };
    let Ok(hh) = h.parse::<u32>() else { return 9 * 60 };
    let Ok(mm) = m.parse::<u32>() else { return 9 * 60 };
    if hh < 24 && mm < 60 { hh * 60 + mm } else { 9 * 60 }
}

pub(crate) fn should_send_tg_remind(
    profile: &CardProfile,
    schedule: &RenewalSchedule,
    today_day: i64,
    now_mins: u32,
) -> bool {
    if !schedule.tg_remind || now_mins < parse_hhmm(&schedule.remind_time) {
        return false;
    }
    let Some(exp_day) = parse_date(&profile.expires_at) else { return false };
    let days_left = exp_day - today_day;
    let remind_days = i64::from(profile.remind_days);
    if days_left > remind_days || days_left < -7 {
        return false;
    }
    let today_str = date(today_day);
    if schedule.last_remind_date.as_deref() == Some(today_str.as_str()) {
        return false;
    }
    if schedule.remind_repeat == "daily" {
        return true;
    }
    let last_day = schedule.last_remind_date.as_deref().and_then(parse_date);
    if days_left > 0 {
        let window_start = exp_day - remind_days;
        last_day.is_none_or(|d| d < window_start)
    } else {
        last_day.is_none_or(|d| d < exp_day)
    }
}

pub(crate) fn auto_renew_due(
    profile: &CardProfile,
    schedule: &RenewalSchedule,
    today_day: i64,
    year: i64,
    month: u32,
    day: u32,
    now_mins: u32,
) -> Option<String> {
    if !schedule.auto_renew
        || profile.renew_sms_number.trim().is_empty()
        || profile.renew_sms_code.trim().is_empty()
        || now_mins < parse_hhmm(&schedule.auto_renew_time)
    {
        return None;
    }
    let period = match schedule.auto_renew_trigger.as_str() {
        "monthly_day" => {
            let target = schedule.auto_renew_day.clamp(1, 31).min(days_in_month(year, month));
            if day != target {
                return None;
            }
            format!("mon:{year:04}-{month:02}")
        }
        "fixed_date" => {
            let target_day = parse_date(&schedule.auto_renew_date)?;
            if today_day != target_day {
                return None;
            }
            format!("date:{}", schedule.auto_renew_date)
        }
        _ => {
            let exp_day = parse_date(&profile.expires_at)?;
            let trigger_day = exp_day - i64::from(schedule.auto_renew_days_before);
            if today_day < trigger_day || today_day > exp_day + 3 {
                return None;
            }
            format!("exp:{}", profile.expires_at)
        }
    };
    (schedule.last_auto_renew_period.as_deref() != Some(period.as_str())).then_some(period)
}

fn card_display_name(rec: &CardRecord, carrier_name: &str) -> String {
    if !rec.profile.alias.trim().is_empty() {
        rec.profile.alias.trim().to_owned()
    } else if !rec.profile.plan_name.trim().is_empty() {
        rec.profile.plan_name.trim().to_owned()
    } else if !carrier_name.is_empty() && carrier_name != "Unknown" {
        format!("{carrier_name} SIM")
    } else {
        "SIM 卡".to_owned()
    }
}

fn format_remind_text(rec: &CardRecord, carrier_name: &str, today_day: i64, is_test: bool) -> String {
    let name = card_display_name(rec, carrier_name);
    let prefix = if is_test { "🔔 SIM 到期提醒（测试）" } else { "⏰ SIM 套餐到期提醒" };
    let mut lines = vec![format!("{prefix}\n卡片：{name}")];
    if !rec.profile.plan_name.trim().is_empty() {
        let price = if rec.profile.plan_price.trim().is_empty() {
            String::new()
        } else {
            format!("（{}）", rec.profile.plan_price.trim())
        };
        lines.push(format!("套餐：{}{}", rec.profile.plan_name.trim(), price));
    }
    if let Some(exp_day) = parse_date(&rec.profile.expires_at) {
        let diff = exp_day - today_day;
        let state = if diff < 0 {
            format!("已过期 {} 天", diff.abs())
        } else if diff == 0 {
            "今日到期".to_owned()
        } else {
            format!("剩余 {diff} 天")
        };
        lines.push(format!("到期：{}（{state}）", rec.profile.expires_at));
    } else {
        lines.push("到期：未设置到期日".to_owned());
    }
    if !rec.profile.renew_sms_number.trim().is_empty() && !rec.profile.renew_sms_code.trim().is_empty() {
        lines.push(format!(
            "续期指令：{} → {}",
            rec.profile.renew_sms_code.trim(),
            rec.profile.renew_sms_number.trim()
        ));
    }
    if !rec.profile.renew_url.trim().is_empty() {
        lines.push(format!("充值链接：{}", rec.profile.renew_url.trim()));
    }
    lines.join("\n")
}

async fn send_tg_notify(inner: &Inner, text: &str) -> Result<()> {
    inner.call("f50.sms", "push_notify", json!({ "text": text })).await.map(|_| ())
}

async fn execute_renewal_sms(
    inner: &Arc<Inner>,
    key: &str,
    number: &str,
    code: &str,
    use_sms_window: bool,
) -> Result<()> {
    let need_window = use_sms_window && sms_path_unavailable(inner).await;
    if need_window {
        let worker = inner.clone();
        let num = number.to_owned();
        let txt = code.to_owned();
        let spec = JobSpec::new("f50.card auto_renew", "sms-window", Duration::from_secs(420)).not_cancellable();
        let job = inner.jobs.start(spec, move |ctx| async move {
            run_sms_window(&worker, &ctx, 45, num, txt, "定时续期".to_owned(), true).await
        })?;
        wait_job(inner, &job, Duration::from_secs(360)).await
    } else {
        let now = unix_now();
        let job = queue_sms(inner, number, code).await?;
        {
            let mut state = inner.card.lock().await;
            let entry = state.cards.entry(key.to_owned()).or_default();
            entry.last_command = Some(CommandRecord {
                label: "定时续期".to_owned(),
                number: number.to_owned(),
                code: code.to_owned(),
                at: now,
                send_job: Some(job.clone()),
                error: None,
            });
            entry.last_reply = None;
            save_send_state(inner, &state).await;
        }
        wait_job(inner, &job, Duration::from_secs(60)).await
    }
}

pub(crate) async fn run_scheduler(inner: Arc<Inner>, shutdown: CancellationToken) {
    let mut tick = tokio::time::interval(SCHEDULER_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = shutdown.cancelled() => return,
            _ = tick.tick() => {}
        }
        let now = unix_now();
        if now < MIN_VALID_UNIX {
            continue;
        }
        let (key, real_id, ident_reply, _) = resolve_identity(&inner).await;
        let rec = ensure_record(&inner, &key, real_id).await;

        // 1. Dynamic SIM -> IMEI pairing: if the active SIM has a bound IMEI with auto-apply enabled
        //    and the modem currently reports a different IMEI, apply it automatically once per boot/card.
        if real_id && rec.profile.auto_apply_imei && rec.profile.bound_imei.len() == 15 {
            let cur_imei = ident_reply["ident"]["imei"].as_str().unwrap_or_default();
            let slot = ident_reply["slot"].as_u64().unwrap_or(1);
            if !cur_imei.is_empty() && cur_imei != rec.profile.bound_imei {
                static APPLIED: std::sync::Mutex<Option<(String, String)>> = std::sync::Mutex::new(None);
                let pair = (key.clone(), rec.profile.bound_imei.clone());
                let should_apply = APPLIED
                    .lock()
                    .map(|mut g| {
                        if g.as_ref() == Some(&pair) {
                            false
                        } else {
                            *g = Some(pair);
                            true
                        }
                    })
                    .unwrap_or(false);
                if should_apply {
                    tracing::info!(
                        card = %key,
                        slot,
                        from = %cur_imei,
                        to = %rec.profile.bound_imei,
                        "card: auto-applying bound IMEI"
                    );
                    let _ = inner
                        .call("f50.modem", "set_imei", json!({ "slot": slot, "imei": rec.profile.bound_imei }))
                        .await;
                }
            }
        }

        // 2. Auto-record 5G SA SMS capability from live transport diagnostics.
        if real_id
            && let Ok(m) = inner.call("f50.modem", "status", json!({})).await
            && m["rat"].as_str() == Some("sa")
            && m["registered"].as_bool() == Some(true)
            && let Ok(list) = inner.call("f50.sms", "list", json!({ "page": 1, "per_page": 1 })).await
        {
            let tr = &list["transport"];
            if let Some(ready) = tr["ready"].as_bool() {
                let reason = if ready {
                    String::new()
                } else {
                    format!(
                        "5G SA: IMS={}, CS={}, NAS=({},{})",
                        tr["ims_reg"].as_u64().map_or("?".to_owned(), |v| v.to_string()),
                        tr["cs_stat"].as_u64().map_or("?".to_owned(), |v| v.to_string()),
                        tr["nas_available"].as_u64().map_or("?".to_owned(), |v| v.to_string()),
                        tr["nas_allowed"].as_u64().map_or("?".to_owned(), |v| v.to_string()),
                    )
                };
                if rec.profile.sa_sms_supported != Some(ready) || rec.profile.sa_sms_reason != reason {
                    let mut state = inner.card.lock().await;
                    if let Some(entry) = state.cards.get_mut(&key) {
                        entry.profile.sa_sms_supported = Some(ready);
                        entry.profile.sa_sms_reason = reason;
                        let _ = store::save(&inner.dir, FILE, &*state).await;
                    }
                }
            }
        }

        let (today_day, year, month, day, hour, minute) = local_parts(now, &inner.tz_path);
        let today_str = date(today_day);
        let now_mins = hour * 60 + minute;

        let snapshot = { inner.card.lock().await.cards.get(&key).cloned() };
        let Some(rec) = snapshot else { continue };

        if should_send_tg_remind(&rec.profile, &rec.schedule, today_day, now_mins) {
            {
                let mut state = inner.card.lock().await;
                if let Some(entry) = state.cards.get_mut(&key) {
                    entry.schedule.last_remind_date = Some(today_str.clone());
                    entry.schedule.last_remind_at = Some(now);
                    entry.schedule.last_remind_error = None;
                    let _ = store::save(&inner.dir, FILE, &*state).await;
                }
            }
            let (_, _, _, carrier) = resolve_identity(&inner).await;
            let text = format_remind_text(&rec, &carrier.name, today_day, false);
            let res = send_tg_notify(&inner, &text).await;
            let mut state = inner.card.lock().await;
            if let Some(entry) = state.cards.get_mut(&key) {
                entry.schedule.last_remind_at = Some(unix_now());
                entry.schedule.last_remind_error = res.err().map(|e| e.to_string());
                let _ = store::save(&inner.dir, FILE, &*state).await;
            }
        }

        if let Some(period) = auto_renew_due(&rec.profile, &rec.schedule, today_day, year, month, day, now_mins) {
            let claimed = {
                let mut state = inner.card.lock().await;
                if let Some(entry) = state.cards.get_mut(&key)
                    && entry.schedule.last_auto_renew_period.as_deref() != Some(period.as_str())
                {
                    entry.schedule.last_auto_renew_period = Some(period);
                    entry.schedule.last_auto_renew_at = Some(now);
                    entry.schedule.last_auto_renew_ok = None;
                    entry.schedule.last_auto_renew_error = None;
                    store::save(&inner.dir, FILE, &*state).await.is_ok()
                } else {
                    false
                }
            };
            if !claimed {
                continue;
            }
            let number = rec.profile.renew_sms_number.trim().to_owned();
            let code = rec.profile.renew_sms_code.trim().to_owned();
            let res = execute_renewal_sms(&inner, &key, &number, &code, rec.schedule.auto_renew_sms_window).await;
            let err_msg = res.as_ref().err().map(ToString::to_string);
            {
                let mut state = inner.card.lock().await;
                if let Some(entry) = state.cards.get_mut(&key) {
                    entry.schedule.last_auto_renew_at = Some(unix_now());
                    entry.schedule.last_auto_renew_ok = Some(res.is_ok());
                    entry.schedule.last_auto_renew_error.clone_from(&err_msg);
                    let _ = store::save(&inner.dir, FILE, &*state).await;
                }
            }
            if rec.schedule.auto_renew_notify_tg {
                let (_, _, _, carrier) = resolve_identity(&inner).await;
                let name = card_display_name(&rec, &carrier.name);
                let msg = match err_msg {
                    None => format!("✅ SIM 定时续期已发送\n卡片：{name}\n指令：{code} → {number}"),
                    Some(e) => format!("❌ SIM 定时续期失败\n卡片：{name}\n指令：{code} → {number}\n原因：{e}"),
                };
                let _ = send_tg_notify(&inner, &msg).await;
            }
        }
    }
}

pub(crate) fn object(inner: &Arc<Inner>) -> Object {
    use Access::{Read, Write};

    let i = inner.clone();
    let builder = Object::builder("f50.card").method(
        "summary",
        Read,
        &[],
        "Non-sensitive summary of the active SIM card's saved plan and expiry.",
        move |_| {
            let i = i.clone();
            async move {
                let st = i.card.lock().await;
                let rec = st.active_key.as_deref().and_then(|k| st.cards.get(k));
                Ok(match rec {
                    Some(r) => json!({
                        "alias": r.profile.alias,
                        "preset": r.profile.preset,
                        "plan_name": r.profile.plan_name,
                        "plan_price": r.profile.plan_price,
                        "activated_at": r.profile.activated_at,
                        "expires_at": r.profile.expires_at,
                        "remind_days": r.profile.remind_days,
                        "bound_imei": r.profile.bound_imei,
                        "auto_apply_imei": r.profile.auto_apply_imei,
                        "sa_sms_supported": r.profile.sa_sms_supported,
                        "sa_sms_reason": r.profile.sa_sms_reason,
                        "first_seen_at": r.first_seen_at,
                    }),
                    None => json!(null),
                })
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "get",
        Write,
        &[],
        "Full SIM card identity, carrier info, plan inquiry state, saved profile, schedule and renewal history.",
        move |_| {
            let i = i.clone();
            async move {
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let mut rec = ensure_record(&i, &key, real_id).await;
                let now = unix_now();
                let should_scan = rec.plan_reply.is_none()
                    || (rec.profile.plan_name.is_empty()
                        && rec.sms_scanned_at.is_none_or(|t| now.saturating_sub(t) >= 60));
                if should_scan && let Some(updated) = scan_inbox_for_plan(&i, &key, false).await {
                    rec = updated;
                }
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "parse_sms",
        Write,
        &[],
        "Scans carrier SMS messages in the inbox and syncs detected plan details to the card profile.",
        move |_| {
            let i = i.clone();
            async move {
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let mut rec = ensure_record(&i, &key, real_id).await;
                if let Some(updated) = scan_inbox_for_plan(&i, &key, true).await {
                    rec = updated;
                }
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, unix_now()))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "set_profile",
        Write,
        PROFILE_FIELDS,
        "Updates the saved profile for the active (or specified) SIM card.",
        move |p| {
            let i = i.clone();
            async move {
                let validated_url = p.str("renew_url").map(validate_renew_url).transpose()?;
                if let Some(d) = p.str("expires_at").filter(|s| !s.is_empty())
                    && parse_date(d).is_none()
                {
                    return Err(Error::field(Code::BadValue, "expires_at", "invalid date"));
                }
                if let Some(d) = p.str("activated_at").filter(|s| !s.is_empty())
                    && parse_date(d).is_none()
                {
                    return Err(Error::field(Code::BadValue, "activated_at", "invalid date"));
                }
                let (detected_key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let key = p.str("card_key").unwrap_or(&detected_key).to_owned();
                let now = unix_now();
                let (next, rec) = {
                    let mut state = i.card.lock().await;
                    let mut st = state.clone();
                    migrate_default(&mut st, &detected_key, real_id);
                    st.active_key = Some(detected_key.clone());
                    let entry = st
                        .cards
                        .entry(key.clone())
                        .or_insert_with(|| CardRecord { first_seen_at: now, ..CardRecord::default() });
                    let prof = &mut entry.profile;
                    if let Some(v) = p.str("alias") {
                        prof.alias = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("preset") {
                        prof.preset = v.to_owned();
                    }
                    if let Some(v) = p.str("activated_at") {
                        prof.activated_at = v.to_owned();
                    }
                    if let Some(v) = p.str("plan_name") {
                        prof.plan_name = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("plan_price") {
                        prof.plan_price = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("billing_cycle") {
                        prof.billing_cycle = if v.is_empty() { "monthly".into() } else { v.to_owned() };
                    }
                    if let Some(v) = p.int("cycle_days").and_then(|n| u32::try_from(n).ok()) {
                        prof.cycle_days = v;
                    }
                    if let Some(v) = p.str("expires_at") {
                        prof.expires_at = v.to_owned();
                    }
                    if let Some(v) = p.int("remind_days").and_then(|n| u32::try_from(n).ok()) {
                        prof.remind_days = v;
                    }
                    if let Some(v) = p.str("plan_sms_number") {
                        prof.plan_sms_number = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("plan_sms_code") {
                        prof.plan_sms_code = v.trim().to_owned();
                    }
                    if let Some(v) = validated_url {
                        prof.renew_url = v;
                    }
                    if let Some(v) = p.str("renew_note") {
                        prof.renew_note = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("renew_sms_number") {
                        prof.renew_sms_number = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("renew_sms_code") {
                        prof.renew_sms_code = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("bound_imei") {
                        prof.bound_imei = v.trim().to_owned();
                    }
                    if let Some(v) = p.bool("auto_apply_imei") {
                        prof.auto_apply_imei = v;
                    }
                    if let Some(v) = p.str("sa_sms_supported") {
                        prof.sa_sms_supported = match v {
                            "yes" => Some(true),
                            "no" => Some(false),
                            _ => None,
                        };
                        if prof.sa_sms_supported != Some(false) {
                            prof.sa_sms_reason.clear();
                        }
                    }
                    if let Some(v) = p.str("sa_sms_reason") {
                        prof.sa_sms_reason = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("notes") {
                        prof.notes = v.trim().to_owned();
                    }
                    let rec = entry.clone();
                    store::save(&i.dir, FILE, &st).await?;
                    *state = st.clone();
                    (st, rec)
                };
                let _ = next;
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "set_schedule",
        Write,
        SCHEDULE_FIELDS,
        "Updates Telegram reminder and scheduled SMS renewal settings for the SIM card.",
        move |p| {
            let i = i.clone();
            async move {
                let validated_url = p.str("renew_url").map(validate_renew_url).transpose()?;
                if let Some(d) = p.str("auto_renew_date").filter(|s| !s.is_empty())
                    && parse_date(d).is_none()
                {
                    return Err(Error::field(Code::BadValue, "auto_renew_date", "invalid date"));
                }
                let (detected_key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let key = p.str("card_key").unwrap_or(&detected_key).to_owned();
                let now = unix_now();
                let rec = {
                    let mut state = i.card.lock().await;
                    let mut st = state.clone();
                    migrate_default(&mut st, &detected_key, real_id);
                    st.active_key = Some(detected_key.clone());
                    let entry = st
                        .cards
                        .entry(key.clone())
                        .or_insert_with(|| CardRecord { first_seen_at: now, ..CardRecord::default() });
                    if let Some(v) = p.bool("tg_remind") {
                        entry.schedule.tg_remind = v;
                    }
                    if let Some(v) = p.int("remind_days").and_then(|n| u32::try_from(n).ok()) {
                        entry.profile.remind_days = v;
                    }
                    if let Some(v) = p.str("remind_repeat") {
                        entry.schedule.remind_repeat = v.to_owned();
                    }
                    if let Some(v) = p.str("remind_time") {
                        entry.schedule.remind_time = v.to_owned();
                    }
                    if let Some(v) = p.bool("auto_renew") {
                        entry.schedule.auto_renew = v;
                    }
                    if let Some(v) = p.str("auto_renew_trigger") {
                        entry.schedule.auto_renew_trigger = v.to_owned();
                    }
                    if let Some(v) = p.int("auto_renew_days_before").and_then(|n| u32::try_from(n).ok()) {
                        entry.schedule.auto_renew_days_before = v;
                    }
                    if let Some(v) = p.int("auto_renew_day").and_then(|n| u32::try_from(n).ok()) {
                        entry.schedule.auto_renew_day = v;
                    }
                    if let Some(v) = p.str("auto_renew_date") {
                        entry.schedule.auto_renew_date = v.to_owned();
                    }
                    if let Some(v) = p.str("auto_renew_time") {
                        entry.schedule.auto_renew_time = v.to_owned();
                    }
                    if let Some(v) = p.bool("auto_renew_sms_window") {
                        entry.schedule.auto_renew_sms_window = v;
                    }
                    if let Some(v) = p.bool("auto_renew_notify_tg") {
                        entry.schedule.auto_renew_notify_tg = v;
                    }
                    if let Some(v) = p.str("renew_sms_number") {
                        entry.profile.renew_sms_number = v.trim().to_owned();
                    }
                    if let Some(v) = p.str("renew_sms_code") {
                        entry.profile.renew_sms_code = v.trim().to_owned();
                    }
                    if let Some(v) = validated_url {
                        entry.profile.renew_url = v;
                    }
                    if let Some(v) = p.str("renew_note") {
                        entry.profile.renew_note = v.trim().to_owned();
                    }

                    if entry.schedule.auto_renew {
                        if entry.profile.renew_sms_number.trim().is_empty() {
                            return Err(Error::field(
                                Code::BadValue,
                                "renew_sms_number",
                                "renewal SMS number is required when scheduled renewal is enabled",
                            ));
                        }
                        if entry.profile.renew_sms_code.trim().is_empty() {
                            return Err(Error::field(
                                Code::BadValue,
                                "renew_sms_code",
                                "renewal SMS code is required when scheduled renewal is enabled",
                            ));
                        }
                        if entry.schedule.auto_renew_trigger == "fixed_date"
                            && entry.schedule.auto_renew_date.is_empty()
                        {
                            return Err(Error::field(
                                Code::BadValue,
                                "auto_renew_date",
                                "date is required for fixed_date trigger",
                            ));
                        }
                    }

                    let rec = entry.clone();
                    store::save(&i.dir, FILE, &st).await?;
                    *state = st;
                    rec
                };
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "test_remind",
        Write,
        &[],
        "Sends a test Telegram expiry reminder for the active SIM card.",
        move |_| {
            let i = i.clone();
            async move {
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let rec = ensure_record(&i, &key, real_id).await;
                let now = unix_now();
                let (today_day, _, _, _, _, _) = local_parts(now, &i.tz_path);
                let text = format_remind_text(&rec, &carrier.name, today_day, true);
                let res = send_tg_notify(&i, &text).await;
                let err_msg = res.as_ref().err().map(ToString::to_string);
                let updated = {
                    let mut state = i.card.lock().await;
                    let entry = state.cards.entry(key.clone()).or_default();
                    entry.schedule.last_remind_at = Some(now);
                    entry.schedule.last_remind_error.clone_from(&err_msg);
                    let cloned = entry.clone();
                    save_send_state(&i, &state).await;
                    cloned
                };
                res?;
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &updated, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "run_renewal",
        Write,
        &[],
        "Sends the configured renewal SMS immediately (using a temporary 4G window on 5G SA if needed).",
        move |_| {
            let i = i.clone();
            async move {
                let _guard = i.asking.lock().await;
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let rec = ensure_record(&i, &key, real_id).await;
                let number = rec.profile.renew_sms_number.trim().to_owned();
                let code = rec.profile.renew_sms_code.trim().to_owned();
                if number.is_empty() || code.is_empty() {
                    return Err(Error::failed("renewal SMS number and code are not configured"));
                }

                let now = unix_now();
                let use_window = rec.schedule.auto_renew_sms_window && sms_path_unavailable(&i).await;
                let (job, updated) = if use_window {
                    let worker = i.clone();
                    let k = key.clone();
                    let num = number.clone();
                    let txt = code.clone();
                    let notify_tg = rec.schedule.auto_renew_notify_tg;
                    let card_name = card_display_name(&rec, &carrier.name);
                    let spec =
                        JobSpec::new("f50.card run_renewal", "sms-window", Duration::from_secs(420)).not_cancellable();
                    let job = i.jobs.start(spec, move |ctx| async move {
                        let res =
                            run_sms_window(&worker, &ctx, 45, num.clone(), txt.clone(), "立即续期".to_owned(), true)
                                .await;
                        let err_msg = res.as_ref().err().map(ToString::to_string);
                        {
                            let mut state = worker.card.lock().await;
                            if let Some(entry) = state.cards.get_mut(&k) {
                                entry.schedule.last_auto_renew_at = Some(unix_now());
                                entry.schedule.last_auto_renew_ok = Some(res.is_ok());
                                entry.schedule.last_auto_renew_error.clone_from(&err_msg);
                                let _ = store::save(&worker.dir, FILE, &*state).await;
                            }
                        }
                        if notify_tg {
                            let msg = match err_msg {
                                None => format!("✅ SIM 续期指令已发送\n卡片：{card_name}\n指令：{txt} → {num}"),
                                Some(e) => {
                                    format!("❌ SIM 续期发送失败\n卡片：{card_name}\n指令：{txt} → {num}\n原因：{e}")
                                }
                            };
                            let _ = send_tg_notify(&worker, &msg).await;
                        }
                        res
                    })?;
                    let cur = { i.card.lock().await.cards.get(&key).cloned().unwrap_or(rec) };
                    (job, cur)
                } else {
                    let job = queue_sms(&i, &number, &code).await?;
                    let updated = {
                        let mut state = i.card.lock().await;
                        let entry = state.cards.entry(key.clone()).or_default();
                        entry.last_command = Some(CommandRecord {
                            label: "立即续期".to_owned(),
                            number: number.clone(),
                            code: code.clone(),
                            at: now,
                            send_job: Some(job.clone()),
                            error: None,
                        });
                        entry.last_reply = None;
                        entry.schedule.last_auto_renew_at = Some(now);
                        entry.schedule.last_auto_renew_ok = Some(true);
                        entry.schedule.last_auto_renew_error = None;
                        let cloned = entry.clone();
                        save_send_state(&i, &state).await;
                        cloned
                    };
                    if rec.schedule.auto_renew_notify_tg {
                        let card_name = card_display_name(&updated, &carrier.name);
                        let msg = format!("📤 SIM 续期指令已发出\n卡片：{card_name}\n指令：{code} → {number}");
                        let _ = send_tg_notify(&i, &msg).await;
                    }
                    (job, updated)
                };

                let tg = is_telegram_ready(&i).await;
                let mut view = card_view(&key, real_id, &updated, &carrier, &ident_reply, tg, now);
                view["job"] = json!(job);
                Ok(view)
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "query_plan",
        Write,
        QUERY_PLAN_FIELDS,
        "Sends a carrier SMS to inquire the current SIM plan and captures the reply.",
        move |p| {
            let i = i.clone();
            async move {
                let _guard = i.asking.lock().await;
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let rec = ensure_record(&i, &key, real_id).await;

                let number = p
                    .str("number")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        let s = rec.profile.plan_sms_number.trim();
                        (!s.is_empty()).then_some(s)
                    })
                    .unwrap_or(carrier.plan_sms_number)
                    .to_owned();
                let code = p
                    .str("code")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        let s = rec.profile.plan_sms_code.trim();
                        (!s.is_empty()).then_some(s)
                    })
                    .unwrap_or(carrier.plan_sms_code)
                    .to_owned();
                if number.is_empty() || code.is_empty() {
                    return Err(Error::failed("cannot determine carrier SMS number/code; specify them manually"));
                }

                let now = unix_now();
                let job = queue_sms(&i, &number, &code).await?;
                let updated = {
                    let mut state = i.card.lock().await;
                    let entry = state.cards.entry(key.clone()).or_default();
                    entry.plan_asked_at = Some(now);
                    entry.plan_asked_to = Some(number);
                    entry.plan_send_job = Some(job);
                    entry.plan_error = None;
                    let rec = entry.clone();
                    save_send_state(&i, &state).await;
                    rec
                };
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &updated, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "send_command",
        Write,
        COMMAND_FIELDS,
        "Sends a quick carrier SMS command (e.g. renewal or unlock code) and records it.",
        move |p| {
            let i = i.clone();
            async move {
                let _guard = i.asking.lock().await;
                let (key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let _ = ensure_record(&i, &key, real_id).await;

                let number = p.str("number").unwrap_or_default().trim().to_owned();
                let code = p.str("code").unwrap_or_default().trim().to_owned();
                let label = p.str("label").map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&code).to_owned();

                let now = unix_now();
                let job = queue_sms(&i, &number, &code).await?;
                let updated = {
                    let mut state = i.card.lock().await;
                    let entry = state.cards.entry(key.clone()).or_default();
                    entry.last_command =
                        Some(CommandRecord { label, number, code, at: now, send_job: Some(job), error: None });
                    entry.last_reply = None;
                    let rec = entry.clone();
                    save_send_state(&i, &state).await;
                    rec
                };
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &updated, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "add_renewal",
        Write,
        RENEWAL_ADD_FIELDS,
        "Records a renewal/top-up entry and optionally updates the card's expiry date.",
        move |p| {
            let i = i.clone();
            async move {
                let (detected_key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let key = p.str("card_key").unwrap_or(&detected_key).to_owned();
                let now = unix_now();
                let date = p.str("date").unwrap_or_default().to_owned();
                let amount = p.str("amount").unwrap_or("").trim().to_owned();
                let new_expires_at = p.str("new_expires_at").unwrap_or("").trim().to_owned();
                let method = p.str("method").unwrap_or("").trim().to_owned();
                let note = p.str("note").unwrap_or("").trim().to_owned();

                let rec = {
                    let mut state = i.card.lock().await;
                    let mut st = state.clone();
                    migrate_default(&mut st, &detected_key, real_id);
                    let entry = st
                        .cards
                        .entry(key.clone())
                        .or_insert_with(|| CardRecord { first_seen_at: now, ..CardRecord::default() });
                    let id = format!("r{now}");
                    if !new_expires_at.is_empty() {
                        entry.profile.expires_at = new_expires_at.clone();
                    }
                    entry.renewals.insert(0, RenewalEntry { id, date, amount, new_expires_at, method, note });
                    entry.renewals.truncate(MAX_RENEWALS);
                    let rec = entry.clone();
                    store::save(&i.dir, FILE, &st).await?;
                    *state = st;
                    rec
                };
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    let builder = builder.method(
        "delete_renewal",
        Write,
        RENEWAL_DEL_FIELDS,
        "Deletes a recorded renewal entry by id.",
        move |p| {
            let i = i.clone();
            async move {
                let (detected_key, real_id, ident_reply, carrier) = resolve_identity(&i).await;
                let key = p.str("card_key").unwrap_or(&detected_key).to_owned();
                let id = p.str("id").unwrap_or_default();
                let now = unix_now();
                let rec = {
                    let mut state = i.card.lock().await;
                    let mut st = state.clone();
                    migrate_default(&mut st, &detected_key, real_id);
                    let entry = st
                        .cards
                        .entry(key.clone())
                        .or_insert_with(|| CardRecord { first_seen_at: now, ..CardRecord::default() });
                    entry.renewals.retain(|r| r.id != id);
                    let rec = entry.clone();
                    store::save(&i.dir, FILE, &st).await?;
                    *state = st;
                    rec
                };
                let tg = is_telegram_ready(&i).await;
                Ok(card_view(&key, real_id, &rec, &carrier, &ident_reply, tg, now))
            }
        },
    );

    let i = inner.clone();
    builder
        .method(
            "sms_window",
            Write,
            SMS_WINDOW_FIELDS,
            "Temporarily switches network mode to 4G to send/receive SMS, then restores the previous mode (a job).",
            move |p| {
                let i = i.clone();
                async move {
                    let number = p.str("number").unwrap_or_default().trim().to_owned();
                    let code = p.str("code").unwrap_or_default().trim().to_owned();
                    let default_hold = if !number.is_empty() && !code.is_empty() { 15 } else { 18 };
                    let hold_seconds =
                        u64::try_from(p.int("hold_seconds").unwrap_or(default_hold)).unwrap_or(default_hold as u64);
                    let wait_reply = p.bool("wait_reply").unwrap_or(false);
                    let label = p.str("label").map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&code).to_owned();
                    let worker = i.clone();
                    let spec =
                        JobSpec::new("f50.card sms_window", "sms-window", Duration::from_secs(420)).not_cancellable();
                    let job = i.jobs.start(spec, move |ctx| async move {
                        run_sms_window(&worker, &ctx, hold_seconds, number, code, label, wait_reply).await
                    })?;
                    Ok(json!({ "job": job }))
                }
            },
        )
        .build()
}

async fn wait_job(inner: &Inner, id: &str, limit: Duration) -> Result<()> {
    let deadline = Instant::now() + limit;
    loop {
        let status = inner.jobs.status(id)?;
        match status.state {
            JobState::Running => {
                if Instant::now() >= deadline {
                    return Err(Error::timeout("waiting for background job"));
                }
                sleep(Duration::from_secs(1)).await;
            }
            JobState::Done => return Ok(()),
            _ => {
                let message = status.error.map_or_else(|| "job interrupted".to_owned(), |e| e.message);
                return Err(Error::failed(message));
            }
        }
    }
}

async fn sync_sms_quiet(inner: &Inner, ctx: &JobCtx) {
    match inner.call("f50.sms", "sync", json!({})).await {
        Ok(v) => {
            if let Some(job) = v["job"].as_str()
                && let Err(e) = wait_job(inner, job, Duration::from_secs(30)).await
            {
                ctx.log(format!("sms sync did not finish cleanly: {e}"));
            }
        }
        Err(e) => ctx.log(format!("sms sync skipped: {e}")),
    }
}

async fn wait_lte_ready(inner: &Inner, ctx: &JobCtx) {
    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if let Ok(m) = inner.call("f50.modem", "status", json!({})).await
            && m["rat"].as_str() == Some("lte")
            && m["registered"].as_bool() == Some(true)
            && m["restarting"].as_bool() != Some(true)
        {
            ctx.log("4G LTE registered");
            return;
        }
        sleep(Duration::from_secs(1)).await;
    }
    ctx.log("4G LTE wait elapsed; continuing");
}

async fn sms_total_count(inner: &Inner) -> u64 {
    inner.call("f50.sms", "unread", json!({})).await.ok().and_then(|v| v["total"].as_u64()).unwrap_or(0)
}

async fn run_sms_window(
    inner: &Inner,
    ctx: &JobCtx,
    hold_seconds: u64,
    number: String,
    code: String,
    label: String,
    wait_reply: bool,
) -> Result<Value> {
    let lock_info = inner.call("f50.lock", "get", json!({})).await?;
    let prev_mode = lock_info["requested_mode"]
        .as_str()
        .or_else(|| lock_info["lock"]["mode"]["label"].as_str())
        .unwrap_or("auto")
        .to_owned();

    let mut switched = false;
    let work_res: Result<(bool, bool)> = async {
        let initial_total = sms_total_count(inner).await;

        if prev_mode != "4g" {
            ctx.log(format!("switching network mode from {prev_mode} to 4g"));
            let res = inner.call("f50.lock", "set", json!({ "kind": "mode", "value": "4g" })).await?;
            switched = true;
            if let Some(job) = res["job"].as_str() {
                wait_job(inner, job, Duration::from_secs(90)).await?;
            }
            wait_lte_ready(inner, ctx).await;
        } else {
            ctx.log("modem is already in 4g mode");
        }

        let mut sent_cmd = false;
        let mut reply_seen = false;

        if !number.is_empty() && !code.is_empty() {
            let (key, real_id, _, carrier) = resolve_identity(inner).await;
            let rec = ensure_record(inner, &key, real_id).await;
            let is_plan_query = code.eq_ignore_ascii_case(carrier.plan_sms_code)
                || (!rec.profile.plan_sms_code.is_empty() && code.eq_ignore_ascii_case(&rec.profile.plan_sms_code))
                || code.eq_ignore_ascii_case("CXTC")
                || code == "108";

            ctx.log(format!("sending SMS to {number}"));
            let now = unix_now();
            let job = queue_sms(inner, &number, &code).await?;
            if wait_reply {
                let mut state = inner.card.lock().await;
                let entry = state.cards.entry(key.clone()).or_default();
                entry.last_command = Some(CommandRecord {
                    label,
                    number: number.clone(),
                    code: code.clone(),
                    at: now,
                    send_job: Some(job.clone()),
                    error: None,
                });
                entry.last_reply = None;
                if is_plan_query {
                    entry.plan_asked_at = Some(now);
                    entry.plan_asked_to = Some(number.clone());
                    entry.plan_send_job = Some(job.clone());
                    entry.plan_error = None;
                }
                save_send_state(inner, &state).await;
            }
            wait_job(inner, &job, Duration::from_secs(45)).await?;
            sent_cmd = true;

            if wait_reply {
                ctx.log(format!("waiting up to {hold_seconds}s for carrier reply"));
                let deadline = Instant::now() + Duration::from_secs(hold_seconds);
                while Instant::now() < deadline {
                    sleep(Duration::from_secs(3)).await;
                    let state = inner.card.lock().await;
                    let got = state.cards.get(&key).is_some_and(|rec| {
                        rec.last_reply.as_ref().is_some_and(|r| r.at >= now)
                            || rec.plan_reply.as_ref().is_some_and(|r| r.at >= now)
                    });
                    drop(state);
                    if got {
                        reply_seen = true;
                        ctx.log("reply captured; settling for 2s before restoring mode");
                        sleep(Duration::from_secs(2)).await;
                        sync_sms_quiet(inner, ctx).await;
                        break;
                    }
                }
            } else {
                ctx.log("SMS sent; restoring previous mode immediately");
            }
        } else {
            sync_sms_quiet(inner, ctx).await;
            ctx.log(format!("polling up to {hold_seconds}s for buffered SMS"));
            let deadline = Instant::now() + Duration::from_secs(hold_seconds);
            while Instant::now() < deadline {
                let cur_total = sms_total_count(inner).await;
                if cur_total > initial_total {
                    reply_seen = true;
                    ctx.log("new SMS arrived; settling 3s for remaining parts");
                    sleep(Duration::from_secs(3)).await;
                    sync_sms_quiet(inner, ctx).await;
                    break;
                }
                sleep(Duration::from_secs(3)).await;
                sync_sms_quiet(inner, ctx).await;
            }
        }

        Ok((sent_cmd, reply_seen))
    }
    .await;

    let mut restore_err: Option<Error> = None;
    if switched {
        ctx.log(format!("restoring network mode to {prev_mode}"));
        let res = async {
            let r = inner.call("f50.lock", "set", json!({ "kind": "mode", "value": prev_mode })).await?;
            if let Some(job) = r["job"].as_str() {
                wait_job(inner, job, Duration::from_secs(90)).await?;
            }
            Ok::<_, Error>(())
        }
        .await;
        if let Err(e) = res {
            ctx.log(format!("failed to restore mode {prev_mode}: {e}"));
            restore_err = Some(e);
        }
    }

    let (sent_cmd, reply_seen) = work_res?;
    if let Some(e) = restore_err {
        return Err(e);
    }

    Ok(json!({
        "prev_mode": prev_mode,
        "switched": switched,
        "sent": sent_cmd,
        "reply_received": reply_seen,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use f50_core::rpc::validate;
    use f50_core::time::days_from_civil;

    #[test]
    fn detects_carrier_and_iccid_year() {
        let cm = detect_carrier(Some("898600D1012490123456"), Some("460001234567890"), None);
        assert_eq!(cm.code, "cmcc");
        assert_eq!(cm.name, "中国移动");
        assert!(!cm.is_iot);
        assert_eq!(cm.iccid_year, Some(2024));
        assert_eq!(cm.plan_sms_number, "10086");

        let iot = detect_carrier(Some("89860402102390000001"), None, None);
        assert_eq!(iot.code, "cmcc");
        assert!(iot.is_iot);
        assert_eq!(iot.iccid_year, Some(2023));

        let mvno = detect_carrier(Some("8985200012345678901"), None, Some("CMHK"));
        assert_eq!(mvno.code, "unknown");
        assert_eq!(mvno.name, "CMHK");
    }

    #[test]
    fn parses_various_plan_replies() {
        let cmcc = "尊敬的客户，您当前套餐为：北京移动冲浪卡200元年包，有效期至2027年05月31日。";
        let p = parse_plan_sms(cmcc);
        assert_eq!(p.plan.as_deref(), Some("北京移动冲浪卡200元年包"));
        assert_eq!(p.expires_at.as_deref(), Some("2027-05-31"));

        let cucc = "【中国联通】您的在用套餐：沃派59元套餐，到期时间：2026/12/31。";
        let p = parse_plan_sms(cucc);
        assert_eq!(p.plan.as_deref(), Some("沃派59元套餐"));
        assert_eq!(p.expires_at.as_deref(), Some("2026-12-31"));

        let ctcc = "资费套餐: 电信星卡29元; 截止日期20270315";
        let p = parse_plan_sms(ctcc);
        assert_eq!(p.plan.as_deref(), Some("电信星卡29元"));
        assert_eq!(p.expires_at.as_deref(), Some("2027-03-15"));

        let en = "Current Plan: Global Roam 30D, valid until 2027-01-15.";
        let p = parse_plan_sms(en);
        assert_eq!(p.plan.as_deref(), Some("Global Roam 30D"));
        assert_eq!(p.expires_at.as_deref(), Some("2027-01-15"));
    }

    #[test]
    fn parses_surfing_cxtc_full_sms_and_auto_applies() {
        let sms = "【套餐查询】尊敬的客户您好，您本月使用套餐及其资源如下：\n\
1.79元冲浪卡2025版，【套餐月费】79\n\
【内含资源】套内含60GB国内通用流量（可结转、不可分享）。\n\
【超套资费】超出后，国内上网每5元可用1GB，用满3GB后每3元可用1GB，不足部分先按照0.03元/MB收取，不使用不收费。国内短信0.1元/条。\n\
【温馨提示】以上资费均不含港澳台。本产品不具备语音功能，不能用于接打电话，不支持携号转网服务。不能转品牌、换套餐，也不能办理群组业务。本产品为为数据卡，如在CPE等PS only非手机终端中使用，可使用4G与5G网络。 如在手机终端中使用可使用4G网络，但无法使用5G网络。\n\
【其他规则】自生效日期起有效期3年，如双方在有效期届满前无异议，有效期自动续展，每次续展3年。当月套外流量费达到600元时暂停上网功能，次月自动恢复；当月可申请打开上网功能继续使用，打开后按当前套餐的套外资费标准收费。无在网要求，变更/退订/销户/携转等无需承担违约责任。如需退订，请前往营业厅销户。[订购渠道]:中国移动营业厅，\n\
2.冲浪卡一年卡-200元档续约，1、办理此礼包一次性扣除账户金额200元，前11个月无法提前取消礼包，已扣除金额无法退还。礼包生效期间，每月享主套餐月费最高减免79元，享5G极速服务，同时获得区域专属流量1440GB（仅限北京市范围内使用），该流量不可分享、不可结转或转赠。\n\
2、有效期内规则如下：\n\
1）需承诺使用冲浪卡套餐。本礼包失效当月月底号码自动离网，可在到期月发送短信KTCLKYNK200X到10086续约。\n\
2）需承诺办理礼包的手机号码与指定的终端持续绑定使用，否则将暂停当月网络功能。如因机卡分离导致网络使用功能暂停，可发送短信HFCLK200LL至10086、致电10086热线或前往营业厅恢复，每月最多可恢复三次。\n\
3）若当月礼包赠送流量用尽，则暂停移动数据上网功能，可发送短信HFCLK200SW至10086、致电10086热线或前往营业厅解除。\n\
4）若您当前套餐为已下架套餐，变更套餐后将无法再选择办理原套餐，只能选择其他在售套餐。\n\
5）礼包生效期内您需要承诺保持中国移动网络使用，如需退订，请前往营业厅进行取消。[订购渠道]:中国移动营业厅。\n\
点击 https://dx.10086.cn/A/09iaIRzm 直达中国移动 APP了解更多详情。【中国移动】";

        let p = parse_plan_sms(sms);
        assert_eq!(p.plan.as_deref(), Some("79元冲浪卡2025版 / 冲浪卡一年卡-200元档续约"));
        assert_eq!(p.price.as_deref(), Some("200元/年"));
        assert_eq!(p.cycle.as_deref(), Some("yearly"));
        assert_eq!(p.renew_sms_number.as_deref(), Some("10086"));
        assert_eq!(p.renew_sms_code.as_deref(), Some("KTCLKYNK200X"));
        assert_eq!(p.url.as_deref(), Some("https://dx.10086.cn/A/09iaIRzm"));
        assert_eq!(p.resources, vec!["60GB 通用", "1440GB 区域专属"]);
        assert_eq!(
            p.commands,
            vec![
                DetectedCommand {
                    label: "机卡分离恢复".into(),
                    number: "10086".into(),
                    code: "HFCLK200LL".into(),
                    sensitive: true,
                },
                DetectedCommand {
                    label: "解除流量断网".into(),
                    number: "10086".into(),
                    code: "HFCLK200SW".into(),
                    sensitive: true,
                },
            ]
        );

        let reply = p.into_reply(100, "10086".into(), sms.into());
        let mut prof = CardProfile::default();
        assert!(apply_parsed_to_profile(&mut prof, &reply, false));
        assert_eq!(prof.plan_name, "79元冲浪卡2025版 / 冲浪卡一年卡-200元档续约");
        assert_eq!(prof.plan_price, "200元/年");
        assert_eq!(prof.billing_cycle, "yearly");
        assert_eq!(prof.renew_sms_number, "10086");
        assert_eq!(prof.renew_sms_code, "KTCLKYNK200X");
        assert_eq!(prof.renew_url, "https://dx.10086.cn/A/09iaIRzm");

        // Monthly-only plan SMS falls back to monthly fee
        let monthly_sms = "【套餐查询】1.79元冲浪卡2025版，【套餐月费】79\n【内含资源】套内含60GB国内通用流量。";
        let mp = parse_plan_sms(monthly_sms);
        assert_eq!(mp.price.as_deref(), Some("79元/月"));
        assert_eq!(mp.cycle.as_deref(), Some("monthly"));

        // Merging an expiry-only reply keeps rich plan details
        let exp_only = parse_plan_sms("尊敬的客户，您已订购冲浪卡年包，有效期至2027年05月31日。").into_reply(
            200,
            "10086".into(),
            "expiry".into(),
        );
        let merged = merge_plan_reply(Some(&reply), exp_only);
        assert_eq!(merged.detected_plan.as_deref(), Some("79元冲浪卡2025版 / 冲浪卡一年卡-200元档续约"));
        assert_eq!(merged.detected_expires_at.as_deref(), Some("2027-05-31"));
        assert_eq!(merged.detected_commands.len(), 2);
    }

    #[test]
    fn validates_renew_urls() {
        assert_eq!(validate_renew_url("  ").expect("empty"), "");
        assert_eq!(validate_renew_url(" https://shop.10086.cn/ ").expect("https"), "https://shop.10086.cn/");
        assert_eq!(validate_renew_url("HTTP://example.com").expect("http"), "HTTP://example.com");
        for bad in ["javascript:alert(1)", "ftp://files.example.com", "shop.10086.cn", "https://", "https://a b"] {
            assert!(validate_renew_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn migrates_default_record_once_real_id_arrives() {
        let mut st = State::default();
        st.cards.insert(
            "default".into(),
            CardRecord {
                first_seen_at: 100,
                profile: CardProfile { alias: "主力卡".into(), ..CardProfile::default() },
                ..CardRecord::default()
            },
        );
        assert!(!migrate_default(&mut st, "default", false));
        assert!(migrate_default(&mut st, "8986001234", true));
        assert!(!st.cards.contains_key("default"));
        assert_eq!(st.cards["8986001234"].profile.alias, "主力卡");
        assert!(!migrate_default(&mut st, "8986001234", true));
    }

    #[test]
    fn tg_remind_once_and_daily() {
        let prof = CardProfile { expires_at: "2026-06-15".into(), remind_days: 7, ..CardProfile::default() };
        let mut sched = RenewalSchedule {
            tg_remind: true,
            remind_repeat: "once".into(),
            remind_time: "09:00".into(),
            ..RenewalSchedule::default()
        };

        // Too early (8 days before expiry)
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 7), 10 * 60));
        // Before 09:00 on window start
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 8), 8 * 60 + 59));
        // Inside window at 09:00 -> fires once
        assert!(should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 8), 9 * 60));
        sched.last_remind_date = Some("2026-06-08".into());
        // Next day still pre-expiry -> "once" does not repeat
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 9), 9 * 60));
        // On expiry day -> fires once more
        assert!(should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 15), 9 * 60));
        sched.last_remind_date = Some("2026-06-15".into());
        // Past expiry -> no repeat in "once"
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 16), 9 * 60));

        // Daily mode repeats every day in [-7..=remind_days]
        sched.remind_repeat = "daily".into();
        assert!(should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 16), 9 * 60));
        // Same day dedup
        sched.last_remind_date = Some("2026-06-16".into());
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 16), 12 * 60));
        // Cutoff after 7 days expired
        assert!(!should_send_tg_remind(&prof, &sched, days_from_civil(2026, 6, 23), 9 * 60));
    }

    #[test]
    fn auto_renew_triggers_and_dedup() {
        let prof = CardProfile {
            expires_at: "2026-06-15".into(),
            renew_sms_number: "10086".into(),
            renew_sms_code: "RENEW".into(),
            ..CardProfile::default()
        };
        let mut sched = RenewalSchedule {
            auto_renew: true,
            auto_renew_trigger: "before_expiry".into(),
            auto_renew_days_before: 2,
            auto_renew_time: "08:30".into(),
            ..RenewalSchedule::default()
        };

        assert_eq!(auto_renew_due(&prof, &sched, days_from_civil(2026, 6, 12), 2026, 6, 12, 9 * 60), None);
        assert_eq!(auto_renew_due(&prof, &sched, days_from_civil(2026, 6, 13), 2026, 6, 13, 8 * 60), None);
        let p = auto_renew_due(&prof, &sched, days_from_civil(2026, 6, 13), 2026, 6, 13, 8 * 60 + 30);
        assert_eq!(p.as_deref(), Some("exp:2026-06-15"));
        sched.last_auto_renew_period = p;
        assert_eq!(auto_renew_due(&prof, &sched, days_from_civil(2026, 6, 14), 2026, 6, 14, 9 * 60), None);

        // Monthly day clamping in February (day 31 -> Feb 28 in 2026)
        sched.auto_renew_trigger = "monthly_day".into();
        sched.auto_renew_day = 31;
        sched.last_auto_renew_period = None;
        let feb = auto_renew_due(&prof, &sched, days_from_civil(2026, 2, 28), 2026, 2, 28, 9 * 60);
        assert_eq!(feb.as_deref(), Some("mon:2026-02"));

        // Fixed date
        sched.auto_renew_trigger = "fixed_date".into();
        sched.auto_renew_date = "2026-07-01".into();
        sched.last_auto_renew_period = None;
        assert_eq!(auto_renew_due(&prof, &sched, days_from_civil(2026, 6, 30), 2026, 6, 30, 9 * 60), None);
        assert_eq!(
            auto_renew_due(&prof, &sched, days_from_civil(2026, 7, 1), 2026, 7, 1, 9 * 60).as_deref(),
            Some("date:2026-07-01")
        );
    }

    #[test]
    fn schedule_field_validation() {
        assert!(
            validate(
                SCHEDULE_FIELDS,
                &json!({
                    "tg_remind": true,
                    "remind_days": 7,
                    "remind_repeat": "daily",
                    "remind_time": "09:30",
                    "auto_renew": true,
                    "auto_renew_trigger": "monthly_day",
                    "auto_renew_day": 15,
                    "auto_renew_time": "08:00",
                    "renew_sms_number": "10086",
                    "renew_sms_code": "RENEW",
                })
            )
            .is_ok()
        );
        assert!(validate(SCHEDULE_FIELDS, &json!({ "remind_time": "25:00" })).is_err());
        assert!(validate(SCHEDULE_FIELDS, &json!({ "remind_repeat": "hourly" })).is_err());
        assert!(validate(SCHEDULE_FIELDS, &json!({ "auto_renew_trigger": "weekly" })).is_err());
        assert!(validate(SCHEDULE_FIELDS, &json!({ "auto_renew_day": 32 })).is_err());
    }
}
