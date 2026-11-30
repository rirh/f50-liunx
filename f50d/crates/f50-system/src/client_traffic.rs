//! Counts routed LAN traffic by MAC, independently of the per-client quota counters.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::{Error, Result, fsx};
use f50_platform::Platform;
use serde::{Deserialize, Serialize};
use tokio::time::{Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use crate::client_limits::{
    Addresses, TIMEOUT, flow_offload_active, local_addresses, nft, reload_firewall, routed_lan_chain, router_sets,
    update_router_sets,
};
use crate::dash::is_mac;

const TABLE: &str = "f50_client_traffic";
const CHECKPOINT: Duration = Duration::from_secs(60);
const SET_SIZE: usize = 4096;

#[derive(Debug, Clone, Copy, Default, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Usage {
    upload_bytes: u64,
    download_bytes: u64,
}

impl Usage {
    fn add(self, other: Self) -> Self {
        Self {
            upload_bytes: self.upload_bytes.saturating_add(other.upload_bytes),
            download_bytes: self.download_bytes.saturating_add(other.download_bytes),
        }
    }
}

pub(crate) type Totals = BTreeMap<String, Usage>;

#[derive(Debug, Clone, Default, Deserialize, Eq, PartialEq, Serialize)]
struct Ledger {
    previous: Totals,
    current: Totals,
}

#[derive(Debug)]
pub(crate) struct ClientTraffic {
    file: PathBuf,
    view: RwLock<Option<Ledger>>,
}

impl ClientTraffic {
    pub(crate) fn new(platform: &Platform) -> Self {
        Self { file: platform.paths().state().join("client-traffic.json"), view: RwLock::default() }
    }

    pub(crate) fn view<'a>(&self, macs: impl Iterator<Item = &'a str>) -> Option<Totals> {
        let snapshot = self.view.read().ok()?;
        let ledger = snapshot.as_ref()?;
        Some(
            macs.map(|mac| {
                let previous = ledger.previous.get(mac).copied().unwrap_or_default();
                let current = ledger.current.get(mac).copied().unwrap_or_default();
                (mac.to_owned(), previous.add(current))
            })
            .collect(),
        )
    }

    fn load(&self) -> Result<Ledger> {
        let Some(text) = fsx::read_opt(&self.file)? else { return Ok(Ledger::default()) };
        serde_json::from_str(&text).map_err(|e| Error::failed(e.to_string()))
    }

    fn save(&self, ledger: &Ledger) -> Result<()> {
        let dir = self.file.parent().ok_or_else(|| Error::failed("client traffic state has no parent directory"))?;
        fsx::private_dir(dir)?;
        let bytes = serde_json::to_vec(ledger).map_err(|e| Error::failed(e.to_string()))?;
        fsx::write_atomic(&self.file, &bytes, 0o600)?;
        fsx::sync_dir(dir)
    }

    pub(crate) async fn run(&self, shutdown: CancellationToken) {
        let mut ledger = match self.load() {
            Ok(ledger) => ledger,
            Err(e) => {
                tracing::warn!(error = %e, "load client traffic history");
                return;
            }
        };
        let mut saved = ledger.clone();
        let mut saved_at = Instant::now();
        let mut next_reload = saved_at;
        let mut addresses = None;
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            let stopping = tokio::select! {
                () = shutdown.cancelled() => true,
                _ = tick.tick() => false,
            };
            let active = match self.sample(&mut ledger, &mut addresses, &mut next_reload, stopping).await {
                Ok(active) => active,
                Err(e) => {
                    tracing::warn!(error = %e, "sample client traffic");
                    false
                }
            };
            if (stopping || saved_at.elapsed() >= CHECKPOINT) && ledger != saved {
                match self.save(&ledger) {
                    Ok(()) => {
                        saved.clone_from(&ledger);
                        saved_at = Instant::now();
                    }
                    Err(e) => tracing::warn!(error = %e, "save client traffic history"),
                }
            }
            if stopping {
                break;
            }
            if let Ok(mut view) = self.view.write() {
                *view = active.then(|| ledger.clone());
            }
        }
    }

    async fn sample(
        &self,
        ledger: &mut Ledger,
        addresses: &mut Option<Addresses>,
        next_reload: &mut Instant,
        stopping: bool,
    ) -> Result<bool> {
        let counts = read_counters().await?;
        let table_exists = counts.is_some();
        if let Some(counts) = counts {
            ledger.current = counts;
        }
        if stopping {
            return Ok(false);
        }

        // Across a daemon restart the kernel table is still live. Only roll the last
        // snapshot into history when the table is gone, and persist before recreating it.
        if !table_exists && !ledger.current.is_empty() {
            let mut previous = ledger.previous.clone();
            for (mac, usage) in &ledger.current {
                let total = previous.entry(mac.clone()).or_default();
                *total = total.add(*usage);
            }
            let next = Ledger { previous, current: Totals::new() };
            self.save(&next)?;
            *ledger = next;
        } else if !self.file.exists() {
            self.save(ledger)?;
        }

        // fw4 uses the state file to exclude offload, which bypasses our bridge hooks.
        if flow_offload_active().await? {
            let now = Instant::now();
            if now < *next_reload {
                return Ok(false);
            }
            *next_reload = now + CHECKPOINT;
            reload_firewall(false).await?;
            if flow_offload_active().await? {
                return Err(Error::failed(
                    "client traffic accounting requires the updated firewall without flow offload",
                ));
            }
        }
        let local = local_addresses().await?;
        if !table_exists {
            install_counters(&local).await?;
        } else if addresses.as_ref() != Some(&local) {
            update_router_sets(TABLE, &local).await?;
        }
        *addresses = Some(local);
        Ok(true)
    }
}

async fn install_counters(addresses: &Addresses) -> Result<()> {
    let mut script = format!("table bridge {TABLE} {{\n");
    router_sets(&mut script, addresses);
    for (name, hook, bridge, side, local) in
        [("upload", "input", "ibrname", "saddr", "daddr"), ("download", "output", "obrname", "daddr", "saddr")]
    {
        let _ = writeln!(script, "set {name} {{ type ether_addr; flags dynamic; size {SET_SIZE}; }}");
        // Count after client_limits has had a chance to drop over-limit traffic.
        routed_lan_chain(&mut script, hook, bridge, local, 10);
        let _ = writeln!(script, "add @{name} {{ ether {side} counter }}\n}}");
    }
    script.push_str("}\n");
    nft(script).await
}

async fn read_counters() -> Result<Option<Totals>> {
    // Older libnftables JSON format omits stateful statements on set elements.
    let out = Cmd::new("nft")
        .args(["-n", "list", "table", "bridge", TABLE])
        .timeout(TIMEOUT)
        .max_output(1024 * 1024)
        .output()
        .await?;
    if !out.success() {
        return if out.stderr.contains("No such file or directory") { Ok(None) } else { Err(out.error("nft")) };
    }
    let mut totals = Totals::new();
    for name in ["upload", "download"] {
        let set = out
            .stdout
            .split_once(&format!("set {name} {{"))
            .and_then(|(_, body)| body.split_once("\n\t}"))
            .map(|(body, _)| body)
            .ok_or_else(|| Error::failed(format!("missing client traffic set {name}")))?;
        let Some((_, elements)) = set.split_once("elements = {") else { continue };
        let (elements, _) =
            elements.split_once('}').ok_or_else(|| Error::failed("incomplete client traffic counters"))?;
        for element in elements.split(',') {
            let mut tokens = element.split_whitespace();
            let Some(mac) = tokens.next() else { continue };
            if !is_mac(mac) {
                return Err(Error::failed("invalid client traffic MAC"));
            }
            let bytes = tokens
                .skip_while(|token| *token != "bytes")
                .nth(1)
                .and_then(|n| n.parse::<u64>().ok())
                .ok_or_else(|| Error::failed("missing client traffic count"))?;
            let usage = totals.entry(mac.to_ascii_lowercase()).or_default();
            if name == "upload" {
                usage.upload_bytes = bytes;
            } else {
                usage.download_bytes = bytes;
            }
        }
    }
    Ok(Some(totals))
}
