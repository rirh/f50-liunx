//! Lightweight OpenWrt crontab manager (`f50.cron`): reads and updates `/etc/crontabs/root`,
//! reloads `/etc/init.d/cron`, and runs a task on demand.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::sanitize::{sanitize_text, tail_bytes};
use f50_core::time::unix_now;
use f50_core::{Error, Result, fsx};
use f50_platform::Platform;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

const META_PREFIX: &str = "# f50-cron: ";
const CRON_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_TIMEOUT: Duration = Duration::from_secs(30);
const RUN_OUT_MAX: usize = 8 * 1024;
const MAX_TASKS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CronTask {
    pub id: String,
    pub name: String,
    pub schedule: String,
    pub command: String,
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct Meta {
    id: String,
    name: String,
    enabled: bool,
}

#[derive(Debug)]
enum Entry {
    Raw(String),
    Task(CronTask),
}

#[derive(Debug)]
pub(crate) struct Cron {
    file: PathBuf,
    lock: Mutex<()>,
}

impl Cron {
    pub(crate) fn new(platform: &Platform) -> Self {
        let file = platform.paths().sys("/etc/crontabs/root");
        Self { file, lock: Mutex::new(()) }
    }

    pub(crate) async fn list(&self) -> Result<Value> {
        let tasks = self.read_tasks()?;
        let service_running = self.service_running().await;
        Ok(json!({ "running": service_running, "tasks": tasks }))
    }

    pub(crate) async fn save(
        &self,
        id: Option<&str>,
        name: &str,
        schedule: &str,
        command: &str,
        enabled: bool,
    ) -> Result<Value> {
        let name = name.trim();
        let schedule = validate_schedule(schedule)?;
        let command = validate_command(command)?;
        if name.is_empty() || name.contains('\n') || name.contains('\r') {
            return Err(Error::bad_value("name"));
        }

        let target_id = id.map(str::trim).filter(|s| !s.is_empty()).map_or_else(new_id, str::to_owned);
        let task = CronTask { id: target_id.clone(), name: name.to_owned(), schedule, command, enabled };

        {
            let _guard = self.lock.lock().await;
            let mut entries = self.read_entries()?;
            let mut replaced = false;
            let mut task_count = 0usize;
            for entry in &mut entries {
                if let Entry::Task(existing) = entry {
                    task_count += 1;
                    if existing.id == target_id {
                        *existing = task.clone();
                        replaced = true;
                    }
                }
            }
            if !replaced {
                if task_count >= MAX_TASKS {
                    return Err(Error::failed("too many scheduled tasks"));
                }
                entries.push(Entry::Task(task));
            }
            self.write_entries(&entries)?;
        }

        self.reload_cron().await;
        self.list().await
    }

    pub(crate) async fn delete(&self, id: &str) -> Result<Value> {
        let id = id.trim();
        let removed = {
            let _guard = self.lock.lock().await;
            let mut entries = self.read_entries()?;
            let before = entries.len();
            entries.retain(|e| !matches!(e, Entry::Task(t) if t.id == id));
            let changed = entries.len() != before;
            if changed {
                self.write_entries(&entries)?;
            }
            changed
        };
        if !removed {
            return Err(Error::not_found("task"));
        }
        self.reload_cron().await;
        self.list().await
    }

    pub(crate) async fn run(&self, id: &str) -> Result<Value> {
        let id = id.trim();
        let task = self.read_tasks()?.into_iter().find(|t| t.id == id).ok_or_else(|| Error::not_found("task"))?;

        let out =
            Cmd::new("sh").args(["-c", &task.command]).timeout(RUN_TIMEOUT).tail_output(RUN_OUT_MAX).output().await?;
        let mut combined = String::new();
        if !out.stdout.is_empty() {
            combined.push_str(&out.stdout);
        }
        if !out.stderr.is_empty() {
            if !combined.is_empty() && !combined.ends_with('\n') {
                combined.push('\n');
            }
            combined.push_str(&out.stderr);
        }
        let cleaned = sanitize_text(tail_bytes(&combined, RUN_OUT_MAX));
        Ok(json!({
            "id": task.id,
            "exit_code": out.status,
            "output": cleaned,
        }))
    }

    fn read_tasks(&self) -> Result<Vec<CronTask>> {
        let entries = self.read_entries()?;
        Ok(entries
            .into_iter()
            .filter_map(|e| match e {
                Entry::Task(t) => Some(t),
                Entry::Raw(_) => None,
            })
            .collect())
    }

    fn read_entries(&self) -> Result<Vec<Entry>> {
        let Some(text) = fsx::read_opt(&self.file)? else {
            return Ok(Vec::new());
        };
        Ok(parse_crontab(&text))
    }

    fn write_entries(&self, entries: &[Entry]) -> Result<()> {
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| Error::failed(format!("create crontab dir: {e}")))?;
        }
        let content = render_crontab(entries);
        fsx::write_atomic(&self.file, content.as_bytes(), 0o600)?;
        Ok(())
    }

    async fn service_running(&self) -> bool {
        Cmd::new("/etc/init.d/cron")
            .arg("running")
            .timeout(CRON_TIMEOUT)
            .output()
            .await
            .is_ok_and(|o| o.status == Some(0))
    }

    async fn reload_cron(&self) {
        let _ = Cmd::new("/etc/init.d/cron").arg("enable").timeout(CRON_TIMEOUT).output().await;
        if let Err(e) = Cmd::new("/etc/init.d/cron").arg("restart").timeout(CRON_TIMEOUT).output().await {
            tracing::warn!("cron restart failed: {e}");
        }
    }
}

fn new_id() -> String {
    let ts = unix_now();
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
    format!("t{:x}{:04x}", ts & 0xffff_ffff, nanos & 0xffff)
}

fn validate_schedule(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(Error::bad_value("schedule"));
    }
    let fields: Vec<&str> = trimmed.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(Error::bad_value("schedule: expected 5 cron fields"));
    }
    for f in &fields {
        if f.is_empty() || !f.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'*' | b'/' | b'-' | b',')) {
            return Err(Error::bad_value("schedule"));
        }
    }
    Ok(fields.join(" "))
}

fn validate_command(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(Error::bad_value("command"));
    }
    Ok(trimmed.to_owned())
}

fn split_cron_line(line: &str) -> Option<(String, String)> {
    let mut rest = line.trim();
    let mut fields = Vec::with_capacity(5);
    for _ in 0..5 {
        let end = rest.find(char::is_whitespace)?;
        let field = &rest[..end];
        if field.is_empty() {
            return None;
        }
        fields.push(field);
        rest = rest[end..].trim_start();
    }
    if rest.is_empty() {
        return None;
    }
    let schedule = validate_schedule(&fields.join(" ")).ok()?;
    Some((schedule, rest.to_owned()))
}

fn parse_crontab(text: &str) -> Vec<Entry> {
    let lines: Vec<&str> = text.lines().collect();
    let mut entries = Vec::new();
    let mut i = 0usize;
    let mut raw_idx = 0usize;

    while i < lines.len() {
        let line = lines[i];
        if let Some(meta_json) = line.strip_prefix(META_PREFIX)
            && let Ok(meta) = serde_json::from_str::<Meta>(meta_json.trim())
            && i + 1 < lines.len()
        {
            let next = lines[i + 1].trim();
            let cron_part = if meta.enabled { next } else { next.strip_prefix('#').map_or(next, str::trim_start) };
            if let Some((schedule, command)) = split_cron_line(cron_part) {
                entries.push(Entry::Task(CronTask {
                    id: meta.id,
                    name: meta.name,
                    schedule,
                    command,
                    enabled: meta.enabled,
                }));
                i += 2;
                continue;
            }
        }

        let trimmed = line.trim();
        if !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && let Some((schedule, command)) = split_cron_line(trimmed)
        {
            raw_idx += 1;
            let name = command.split_whitespace().next().unwrap_or("cron").to_owned();
            entries.push(Entry::Task(CronTask {
                id: format!("raw-{raw_idx}"),
                name,
                schedule,
                command,
                enabled: true,
            }));
            i += 1;
            continue;
        }

        entries.push(Entry::Raw(line.to_owned()));
        i += 1;
    }
    entries
}

fn render_crontab(entries: &[Entry]) -> String {
    let mut out = String::new();
    for entry in entries {
        match entry {
            Entry::Raw(line) => {
                let _ = writeln!(out, "{line}");
            }
            Entry::Task(t) => {
                let meta = Meta { id: t.id.clone(), name: t.name.clone(), enabled: t.enabled };
                if let Ok(json_str) = serde_json::to_string(&meta) {
                    let _ = writeln!(out, "{META_PREFIX}{json_str}");
                }
                if t.enabled {
                    let _ = writeln!(out, "{} {}", t.schedule, t.command);
                } else {
                    let _ = writeln!(out, "# {} {}", t.schedule, t.command);
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_managed_and_unmanaged() {
        let input = "\
# user comment
30 4 * * * /usr/bin/f50-sms-pull 25 >/dev/null 2>&1
# f50-cron: {\"id\":\"abc123\",\"name\":\"Nightly reboot\",\"enabled\":false}
# 0 3 * * 0 reboot
";
        let entries = parse_crontab(input);
        assert_eq!(entries.len(), 3);
        let tasks: Vec<&CronTask> = entries
            .iter()
            .filter_map(|e| match e {
                Entry::Task(t) => Some(t),
                Entry::Raw(_) => None,
            })
            .collect();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0].id, "raw-1");
        assert_eq!(tasks[0].schedule, "30 4 * * *");
        assert!(tasks[0].enabled);
        assert_eq!(tasks[1].id, "abc123");
        assert_eq!(tasks[1].name, "Nightly reboot");
        assert!(!tasks[1].enabled);
        assert_eq!(tasks[1].command, "reboot");

        let rendered = render_crontab(&entries);
        let reparsed = parse_crontab(&rendered);
        assert_eq!(reparsed.len(), 3);
    }

    #[test]
    fn schedule_validation() {
        assert!(validate_schedule("30 4 * * *").is_ok());
        assert!(validate_schedule("*/15 * * * 1-5").is_ok());
        assert!(validate_schedule("0 4 * *").is_err());
        assert!(validate_schedule("30 4 * * *\nreboot").is_err());
        assert!(validate_schedule("@daily * * * *").is_err());
    }
}
