//! The current SIM's last carrier traffic report, assembled from replies to one on-demand SMS query.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use f50_core::jobs::{JobSpec, JobState};
use f50_core::rpc::{Access, Field, Object, Rule};
use f50_core::{Error, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};

use crate::{Inner, balance, store};

const FILE: &str = "carrier-traffic.json";
const KIND: &str = "carrier-traffic";
const EVERY: Duration = Duration::from_secs(3);
const REPLY_WAIT: Duration = Duration::from_secs(180);
const REPLY_SETTLE: Duration = Duration::from_secs(15);
const QUERY: &[Field] = &[
    Field::opt("number", Rule::Word { re: r"\+?[0-9]{3,20}", max: 21 }),
    Field::opt("code", Rule::Text { max_bytes: 40, max_chars: 20 }),
];

static AMOUNT: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used)]
    Regex::new(r"(?i)([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|B|T|G|M|K|字节)").unwrap()
});

#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct State {
    imsi: String,
    reading: Option<Reading>,
    #[serde(skip)]
    job: Option<String>,
}

impl State {
    pub fn load(dir: &Path) -> Self {
        store::load(dir, FILE)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Reading {
    total: Option<u64>,
    used: Option<u64>,
    remaining: Option<u64>,
    general_remaining: Option<u64>,
    exclusive_remaining: Option<u64>,
    carried_over: Option<u64>,
    at: u64,
    general: bool,
}

impl Reading {
    fn merge(&mut self, reply: Self) {
        self.total = reply.total.or(self.total);
        self.used = reply.used.or(self.used);
        self.exclusive_remaining = reply.exclusive_remaining.or(self.exclusive_remaining);
        if reply.remaining.is_some() {
            self.remaining = reply.remaining;
            self.carried_over = reply.carried_over;
        }
        self.at = self.at.max(reply.at);
    }

    fn has_summary(&self) -> bool {
        self.total.is_some() || self.used.is_some() || self.remaining.is_some()
    }

    fn has_data(&self) -> bool {
        self.has_summary() || self.exclusive_remaining.is_some()
    }
}

fn preset(imsi: &str) -> Option<(&'static str, &'static str)> {
    let (number, _) = balance::carrier_query(imsi.get(..5)?)?;
    let code = if number == "10001" { "108" } else { "CXLL" };
    Some((number, code))
}

async fn imsi(inner: &Inner) -> Result<String> {
    let identity = inner.call("f50.modem", "identity", json!({})).await?;
    Ok(identity["ident"]["imsi"].as_str().unwrap_or_default().to_owned())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    Overall,
    General,
    Exclusive,
    Other,
}

/// Retain the scope for following figures such as "定向流量：已用…，剩余…".
fn scope(label: &str, previous: Scope) -> Scope {
    if ["定向", "闲时", "夜间", "省内", "漫游", "专用", "加油包", "叠加包", "赠送", "结转"]
        .iter()
        .any(|&part| label.contains(part))
    {
        Scope::Other
    } else if label.contains("专属流量") {
        Scope::Exclusive
    } else if label.contains("通用") {
        Scope::General
    } else if ["总流量", "流量总量", "流量合计", "流量汇总", "总体流量", "套餐内流量"]
        .iter()
        .any(|&part| label.contains(part))
    {
        Scope::Overall
    } else {
        previous
    }
}

fn parse(text: &str, at: u64) -> [Reading; 2] {
    let mut readings = [Reading::default(), Reading { general: true, ..Reading::default() }];
    let mut current_scope = Scope::Overall;
    for clause in text.split(['，', ',', '。', '；', ';', '\n']) {
        let mut end = 0;
        let mut amounts = AMOUNT.captures_iter(clause).peekable();
        while let Some(first) = amounts.next() {
            let Some(found) = first.get(0) else { continue };
            let label = &clause[end..found.start()];
            end = found.end();
            let mut bytes = amount(&first);
            // Two adjacent units may form one value, for example "1GB128MB".
            while let Some(next) = amounts.peek() {
                let Some(part) = next.get(0) else { break };
                if !clause[end..part.start()].trim().is_empty() {
                    break;
                }
                bytes += amount(next);
                end = part.end();
                let _ = amounts.next();
            }
            let included_carryover = current_scope == Scope::General
                && readings[1].remaining.is_some()
                && (label.contains("（含上月结转") || label.contains("(含上月结转"));
            if !included_carryover {
                current_scope = scope(label, current_scope);
            }
            if !(0.0..=(1u64 << 53) as f64 - 1.0).contains(&bytes)
                || ["不足", "不超过", "小于", "超过", "将获得", "可获", "可享", "领取"]
                    .iter()
                    .any(|&part| label.contains(part))
            {
                continue;
            }
            let reading = match current_scope {
                Scope::General => &mut readings[1],
                Scope::Overall | Scope::Exclusive => &mut readings[0],
                Scope::Other => continue,
            };
            let field = if included_carryover {
                &mut reading.carried_over
            } else if current_scope == Scope::Exclusive {
                if !label.contains("剩余") {
                    continue;
                }
                &mut reading.exclusive_remaining
            } else if label.contains("剩余") {
                reading.carried_over = None;
                &mut reading.remaining
            } else if ["已用", "已使用", "已消耗", "使用量", "累计使用"].iter().any(|&part| label.contains(part))
            {
                &mut reading.used
            } else if ["总量", "总流量", "合计", "流量共", "流量总计", "流量包含"]
                .iter()
                .any(|&part| label.contains(part))
            {
                &mut reading.total
            } else {
                continue;
            };
            *field = Some(bytes.round() as u64);
            reading.at = at;
        }
        if end == 0 {
            current_scope = scope(clause, current_scope);
        }
    }
    readings
}

fn amount(value: &regex::Captures<'_>) -> f64 {
    let multiplier = match value[2].as_bytes()[0].to_ascii_uppercase() {
        b'T' => 1024_f64.powi(4),
        b'G' => 1024_f64.powi(3),
        b'M' => 1024_f64.powi(2),
        b'K' => 1024_f64,
        _ => 1.0,
    };
    value[1].parse::<f64>().unwrap_or(f64::NAN) * multiplier
}

async fn thread(inner: &Inner, number: &str) -> Result<Value> {
    inner.call("f50.sms", "list", json!({ "peer": number, "page": 1, "per_page": 30 })).await
}

fn messages(thread: &Value) -> impl DoubleEndedIterator<Item = &Value> {
    thread["messages"].as_array().into_iter().flatten()
}

async fn send(inner: &Inner, number: &str, code: &str) -> Result<()> {
    let sent = inner.call("f50.sms", "send", json!({ "number": number, "text": code })).await?;
    let job = sent["job"].as_str().ok_or_else(|| Error::failed("SMS send did not return a job"))?;
    loop {
        let status = inner.jobs.status(job)?;
        match status.state {
            JobState::Running => sleep(EVERY).await,
            JobState::Done => return Ok(()),
            _ => {
                let message = status.error.map_or_else(|| "SMS send interrupted".to_owned(), |e| e.message);
                return Err(Error::failed(message));
            }
        }
    }
}

async fn collect(inner: &Inner, number: &str, code: &str) -> Result<Reading> {
    // Keep the baseline before starting the send. A fast reply can arrive before the send job settles.
    let before = thread(inner, number).await?;
    let after = messages(&before).next().and_then(|m| m["id"].as_u64()).unwrap_or_default();
    send(inner, number, code).await?;
    let mut replies = BTreeMap::new();
    let mut last_data: Option<Instant> = None;
    let deadline = Instant::now() + REPLY_WAIT;
    loop {
        let reply = thread(inner, number).await?;
        let mut incomplete = false;
        for m in messages(&reply).rev().filter(|m| m["dir"] == "in") {
            let Some(id) = m["id"].as_u64().filter(|id| *id > after) else { continue };
            if !m["incomplete"].is_null() {
                incomplete = true;
                continue;
            }
            if replies.contains_key(&id) {
                continue;
            }
            let parsed = parse(m["text"].as_str().unwrap_or_default(), m["pooled"].as_u64().unwrap_or_default());
            if parsed.iter().any(Reading::has_data) {
                last_data = Some(Instant::now());
            }
            replies.insert(id, parsed);
        }
        if Instant::now() >= deadline || (!incomplete && last_data.is_some_and(|at| at.elapsed() >= REPLY_SETTLE)) {
            let mut readings = [Reading::default(), Reading { general: true, ..Reading::default() }];
            for reply in replies.into_values() {
                for (reading, fields) in readings.iter_mut().zip(reply) {
                    reading.merge(fields);
                }
            }
            let [mut overall, mut general] = readings;
            if !overall.has_summary() && general.has_summary() {
                general.exclusive_remaining = overall.exclusive_remaining;
                general.at = general.at.max(overall.at);
                return Ok(general);
            }
            overall.general_remaining = general.remaining;
            overall.carried_over = general.carried_over;
            overall.at = overall.at.max(general.at);
            return overall
                .has_data()
                .then_some(overall)
                .ok_or_else(|| Error::timeout("a recognizable carrier traffic reply"));
        }
        sleep(EVERY).await;
    }
}

pub(crate) fn object(inner: &Arc<Inner>) -> Object {
    let reader = inner.clone();
    let writer = inner.clone();
    Object::builder("f50.carrier_traffic")
        .method("get", Access::Read, &[], "The last traffic report for the active SIM.", move |_| {
            let inner = reader.clone();
            async move {
                let imsi = imsi(&inner).await?;
                let st = Inner::lock(&inner.carrier_traffic);
                let reading = st.reading.as_ref().filter(|_| st.imsi == imsi);
                let job = st.job.as_ref().and_then(|id| inner.jobs.status(id).ok());
                let preset = preset(&imsi).map(|(number, code)| json!({ "number": number, "code": code }));
                let error = job.as_ref().and_then(|j| j.error.as_ref()).map(|e| &e.message);
                Ok(json!({
                    "reading": reading,
                    "preset": preset,
                    "error": error,
                    "pending": job.as_ref().is_some_and(|j| j.state == JobState::Running),
                }))
            }
        })
        .method("query", Access::Write, QUERY, "Queries the carrier's traffic figures by SMS as a job.", move |p| {
            let inner = writer.clone();
            async move {
                let sim = imsi(&inner).await?;
                if sim.is_empty() {
                    return Err(Error::failed("SIM identity is not available yet"));
                }
                let (default_number, default_code) = preset(&sim).unwrap_or_default();
                let number = p.str("number").filter(|v| !v.is_empty()).unwrap_or(default_number).to_owned();
                let code = p.str("code").map(str::trim).filter(|v| !v.is_empty()).unwrap_or(default_code).to_owned();
                if number.is_empty() || code.is_empty() {
                    return Err(Error::failed("set the carrier number and its traffic query code"));
                }
                let worker = inner.clone();
                let spec = JobSpec::new("f50.carrier_traffic query", KIND, Duration::from_secs(360)).not_cancellable();
                let mut state = Inner::lock(&inner.carrier_traffic);
                let job = inner.jobs.start(spec, move |_| async move {
                    let reading = collect(&worker, &number, &code).await?;
                    if imsi(&worker).await? != sim {
                        return Err(Error::failed("the active SIM changed during the query"));
                    }
                    let next = State { imsi: sim, reading: Some(reading), job: None };
                    store::save(&worker.dir, FILE, &next).await?;
                    let mut state = Inner::lock(&worker.carrier_traffic);
                    state.imsi = next.imsi;
                    state.reading = next.reading;
                    Ok(json!({ "updated": true }))
                })?;
                state.job = Some(job.clone());
                Ok(json!({ "job": job }))
            }
        })
        .build()
}
