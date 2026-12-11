//! The write side of `f50.system`: hostname, timezone, password, reboot, power-off, logs. The validation is
//! f50-api's (`m_system_hostname`, `m_system_timezone`, `m_system_password`, `m_logs`).

use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::rpc::matches;
use f50_core::sanitize::{sanitize_text, tail_bytes};
use f50_core::{Error, Result};
use serde_json::{Value, json};

use crate::System;

/// `name`: a single label, as f50-api took it.
pub(crate) const HOSTNAME_RE: &str = "[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
pub(crate) const ZONE_RE: &str = "UTC|[A-Z][A-Za-z_+-]{1,30}(/[A-Za-z0-9_+-]{1,30}){1,2}";
const TZ_RE: &str = "[A-Za-z0-9<>+,./:-]{1,64}";
/// The logs' reply: at most this many bytes, the newest kept.
const LOGS_MAX: usize = 256 * 1024;
/// The reply leaves first: the action waits this long.
const ACTION_DELAY: Duration = Duration::from_secs(2);

/// LuCI's zone table: `'Asia/Shanghai': 'CST-8',` per line (zoneinfo2ucode.pl).
const LUCI_ZONEINFO: &str = "/usr/share/ucode/luci/zoneinfo.uc";

/// The browsers' (ICU's) old names of zones LuCI's table lists under their current one.
const ALIASES: &[(&str, &str)] = &[
    ("Africa/Asmera", "Africa/Asmara"),
    ("America/Buenos_Aires", "America/Argentina/Buenos_Aires"),
    ("America/Catamarca", "America/Argentina/Catamarca"),
    ("America/Coral_Harbour", "America/Atikokan"),
    ("America/Cordoba", "America/Argentina/Cordoba"),
    ("America/Godthab", "America/Nuuk"),
    ("America/Indianapolis", "America/Indiana/Indianapolis"),
    ("America/Jujuy", "America/Argentina/Jujuy"),
    ("America/Louisville", "America/Kentucky/Louisville"),
    ("America/Mendoza", "America/Argentina/Mendoza"),
    ("Asia/Calcutta", "Asia/Kolkata"),
    ("Asia/Katmandu", "Asia/Kathmandu"),
    ("Asia/Rangoon", "Asia/Yangon"),
    ("Asia/Saigon", "Asia/Ho_Chi_Minh"),
    ("Atlantic/Faeroe", "Atlantic/Faroe"),
    ("Europe/Kiev", "Europe/Kyiv"),
    ("Pacific/Enderbury", "Pacific/Kanton"),
    ("Pacific/Ponape", "Pacific/Pohnpei"),
    ("Pacific/Truk", "Pacific/Chuuk"),
];

/// The TZ string of `zone` (or of the zone it is an old name of) in LuCI's table.
fn luci_tz(table: &str, zone: &str) -> Option<String> {
    let current = ALIASES.iter().find(|(old, _)| *old == zone).map(|(_, new)| *new);
    luci_row(table, zone).or_else(|| luci_row(table, current?))
}

fn luci_row(table: &str, zone: &str) -> Option<String> {
    let key = format!("'{zone}':");
    table.lines().find_map(|l| {
        let v = l.trim().strip_prefix(&key)?.trim().trim_end_matches(',').trim();
        Some(v.strip_prefix('\'')?.strip_suffix('\'')?.to_owned())
    })
}

/// OpenWrt keeps a POSIX TZ string: the last line of the zone's file (`UTC0` for UTC).
pub(crate) fn tz_of(zone: &str, zonefile: Option<&str>) -> Result<String> {
    if zone.contains("..") || !matches(ZONE_RE, zone) {
        return Err(Error::bad_value("zone"));
    }
    if zone == "UTC" {
        return Ok("UTC0".into());
    }
    let tz = zonefile.and_then(|t| t.lines().rev().find(|l| !l.trim().is_empty())).unwrap_or("").trim();
    if matches(TZ_RE, tz) { Ok(tz.to_owned()) } else { Err(Error::unsupported(format!("zoneinfo for {zone}"))) }
}

fn tail_lines(text: &str, lines: usize, trimmed_head: bool) -> String {
    if lines == 0 {
        return String::new();
    }
    let s = if trimmed_head { text.split_once('\n').map_or("", |(_, rest)| rest) } else { text };
    let v: Vec<&str> = s.lines().collect();
    v[v.len().saturating_sub(lines)..].join("\n")
}

fn fit_tail_lines(section: &str, max_bytes: usize) -> &str {
    if section.len() <= max_bytes {
        return section;
    }
    let tail = tail_bytes(section, max_bytes);
    let prefix_len = section.len() - tail.len();
    if prefix_len > 0 && section.as_bytes()[prefix_len - 1] != b'\n' {
        return tail.split_once('\n').map_or(tail, |(_, rest)| rest);
    }
    tail
}

fn format_logs(
    lines: usize,
    dmesg: &str,
    dmesg_trimmed: bool,
    logread: &str,
    logread_trimmed: bool,
    max_bytes: usize,
) -> String {
    let h1 = format!("--- dmesg (last {lines} lines)\n");
    let h2 = format!("\n--- system log (last {lines} lines)\n");
    let d = tail_lines(dmesg, lines, dmesg_trimmed);
    let l = tail_lines(logread, lines, logread_trimmed);
    let budget = max_bytes.saturating_sub(h1.len() + h2.len() + 1);
    let (d, l) = if d.len() + l.len() <= budget {
        (d.as_str(), l.as_str())
    } else {
        let half = budget / 2;
        let d_cap = half + (budget - half).saturating_sub(l.len());
        let d_fit = fit_tail_lines(&d, d_cap);
        let l_cap = budget.saturating_sub(d_fit.len());
        let l_fit = fit_tail_lines(&l, l_cap);
        (d_fit, l_fit)
    };
    format!("{h1}{d}{h2}{l}\n")
}

impl System {
    pub(crate) async fn set_hostname(&self, name: &str) -> Result<Value> {
        if !matches(HOSTNAME_RE, name) {
            return Err(Error::bad_value("name"));
        }
        self.inner.platform.system().set_hostname(name).await?;
        Ok(json!({ "hostname": name }))
    }

    pub(crate) async fn set_timezone(&self, zone: &str) -> Result<Value> {
        let file = self.inner.platform.paths().sys(format!("/usr/share/zoneinfo/{zone}"));
        let text = if zone != "UTC" && !zone.contains("..") {
            // a zone file holds binary data before the TZ footer; OpenWrt ships no zoneinfo unless a zoneinfo
            // package is installed, so LuCI's table (which every LuCI image has) answers otherwise
            std::fs::read(&file).ok().map(|b| String::from_utf8_lossy(&b).into_owned()).or_else(|| {
                let table = std::fs::read_to_string(self.inner.platform.paths().sys(LUCI_ZONEINFO)).ok()?;
                luci_tz(&table, zone)
            })
        } else {
            None
        };
        let tz = tz_of(zone, text.as_deref())?;
        self.inner.platform.system().set_timezone(zone, &tz).await?;
        Ok(json!({ "timezone": zone }))
    }

    pub(crate) async fn set_password(&self, password: &str) -> Result<Value> {
        if password.is_empty() {
            return Err(Error::missing("password"));
        }
        self.inner.platform.system().set_password("root", password).await?;
        Ok(json!({ "user": "root" }))
    }

    pub(crate) fn reboot(&self) -> Result<Value> {
        self.inner.platform.system().reboot_after(ACTION_DELAY)?;
        Ok(json!({}))
    }

    pub(crate) fn poweroff(&self) -> Result<Value> {
        self.inner.platform.system().poweroff_after(ACTION_DELAY)?;
        Ok(json!({}))
    }

    /// The kernel's and the system log's last `lines` lines (`dmesg`, `logread`), sanitised, the newest 256 KiB.
    pub(crate) async fn logs(&self, lines: usize) -> Result<Value> {
        let lines_arg = lines.to_string();
        let (dmesg_res, logread_res) = tokio::join!(
            Cmd::new("dmesg").timeout(Duration::from_secs(20)).tail_output(LOGS_MAX).output(),
            Cmd::new("logread")
                .args(["-l", &lines_arg])
                .timeout(Duration::from_secs(20))
                .tail_output(LOGS_MAX)
                .output(),
        );
        let dmesg = dmesg_res.map(|o| o.stdout).unwrap_or_default();
        let logread = logread_res.map(|o| o.stdout).unwrap_or_default();
        let text = format_logs(lines, &dmesg, dmesg.len() >= LOGS_MAX, &logread, logread.len() >= LOGS_MAX, LOGS_MAX);
        Ok(json!({ "text": sanitize_text(tail_bytes(&text, LOGS_MAX)) }))
    }

    /// A fingerprint of the newest kernel and system log line: it changes when either log gains a line, and says
    /// nothing of what the lines are (the logs are private; this is a read, pushed on `f50.live` to every login), so
    /// the log page knows when to read `logs` again. Two short reads: `dmesg`'s tail and `logread -l 1`.
    pub(crate) async fn logs_mark(&self) -> Result<Value> {
        use std::hash::{Hash, Hasher};
        let (dmesg_res, logread_res) = tokio::join!(
            Cmd::new("dmesg").timeout(Duration::from_secs(5)).tail_output(8 * 1024).output(),
            Cmd::new("logread").args(["-l", "1"]).timeout(Duration::from_secs(5)).tail_output(4 * 1024).output(),
        );
        let dmesg = dmesg_res.map(|o| o.stdout).unwrap_or_default();
        let logread = logread_res.map(|o| o.stdout).unwrap_or_default();
        let mut h = std::collections::hash_map::DefaultHasher::new();
        dmesg.lines().last().unwrap_or_default().hash(&mut h);
        logread.lines().last().unwrap_or_default().hash(&mut h);
        Ok(json!({ "mark": format!("{:016x}", h.finish()) }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zones_as_the_shell_api() {
        assert_eq!(tz_of("UTC", None).expect("utc"), "UTC0");
        let table = "export default {\n\t'Asia/Shanghai': 'CST-8',\n\t'Europe/Istanbul': '<+03>-3',\n};\n";
        assert_eq!(luci_tz(table, "Asia/Shanghai").as_deref(), Some("CST-8"));
        assert_eq!(luci_tz(table, "Europe/Istanbul").as_deref(), Some("<+03>-3"));
        assert_eq!(luci_tz(table, "Asia/Shang"), None);
        let kolkata = "\t'Asia/Kolkata': 'IST-5:30',\n";
        assert_eq!(luci_tz(kolkata, "Asia/Calcutta").as_deref(), Some("IST-5:30"));
        assert_eq!(tz_of("Asia/Shanghai", luci_tz(table, "Asia/Shanghai").as_deref()).expect("sh"), "CST-8");
        assert_eq!(tz_of("Europe/Istanbul", Some("TZif...\n<+03>-3\n")).expect("ist"), "<+03>-3");
        assert_eq!(tz_of("Europe/Nowhere", None).map_err(|e| e.code()), Err(f50_core::Code::Unsupported));
        assert_eq!(tz_of("Europe/../etc", None).map_err(|e| e.code()), Err(f50_core::Code::BadValue));
        assert_eq!(tz_of("europe/x", None).map_err(|e| e.code()), Err(f50_core::Code::BadValue));
        assert!(matches(HOSTNAME_RE, "F50-home") && !matches(HOSTNAME_RE, "-x") && !matches(HOSTNAME_RE, "a.b"));
    }

    #[test]
    fn logs_formatting_keeps_headers_and_clean_line_boundaries() {
        let dmesg = (1..=30).map(|i| format!("dmesg line {i:02}")).collect::<Vec<_>>().join("\n");
        let logread = (1..=30).map(|i| format!("syslog line {i:02}")).collect::<Vec<_>>().join("\n");
        let out = format_logs(20, &format!("cut_half\n{dmesg}"), true, &format!("cut_sys\n{logread}"), true, 240);
        assert!(out.len() <= 240, "len={} > 240", out.len());
        assert!(out.starts_with("--- dmesg (last 20 lines)\n"));
        assert!(out.contains("\n--- system log (last 20 lines)\n"));
        assert!(!out.contains("cut_half"));
        assert!(!out.contains("cut_sys"));
        assert!(out.contains("dmesg line 30"));
        assert!(out.contains("syslog line 30"));

        let small = format_logs(2, "a\nb\nc\n", false, "x\ny\nz\n", false, 1024);
        assert_eq!(small, "--- dmesg (last 2 lines)\nb\nc\n--- system log (last 2 lines)\ny\nz\n");
    }
}
