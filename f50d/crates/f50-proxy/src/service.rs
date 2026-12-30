//! What the methods, the jobs and the supervisor share, and the two transitions: on (engine started, routes, nft)
//! and off (nft, routes, engine stopped).
//!
//! The profile and the runtime state sit behind one std mutex, never held across an await. Everything that
//! changes the profile or the engine's run holds `ops` (a tokio mutex) for the whole change, so two changes never
//! interleave their writes or their starts; engine calls that only read (status, connections, logs) do not take it.
//! A change is made on a copy, written, and only then becomes the profile: a failed write changes nothing.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use f50_core::jobs::Jobs;
use f50_core::{Error, Result, fsx};
use f50_platform::Platform;
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::time::Instant;

use crate::ProxyConfig;
use crate::client::Engine;
use crate::firewall::{self, Spec};
use crate::profile::{Profile, Routing};
use crate::request::{self, Ports};
use crate::uplink::Uplink;

/// The engine's start: it may fetch rule sets before it answers.
pub(crate) const START_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const SHORT: Duration = Duration::from_secs(5);
/// After a failed start, the supervisor tries again this much later.
pub(crate) const RETRY_AFTER: Duration = Duration::from_secs(30);

/// Where the run is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Off,
    Starting,
    Running,
    Error,
}

#[derive(Debug)]
pub(crate) struct State {
    pub profile: Profile,
    pub phase: Phase,
    /// Why it is not running, for people.
    pub error: Option<String>,
    /// Our start request is what the engine runs (false after the engine or f50d restarted).
    pub started: bool,
    /// The WAN path the running interception was enabled on.
    pub uplink: Option<Uplink>,
    /// The routes and the nft table are in place.
    pub firewall: bool,
    /// Kill-switch nft table is dropping WAN traffic (`fail_closed` active).
    pub blocked: bool,
    /// The last delay test of each node by name: `Some(ms)`, `None` when it failed.
    pub delays: HashMap<String, Option<i64>>,
    /// Monotonic, in-memory only. Manual selections and probes never consult this.
    pub entry_cooldowns: HashMap<crate::nodes::Entry, Instant>,
    /// No automatic start before this (after a failed one).
    pub retry_at: Option<Instant>,
}

/// The token that says `ops` is held.
pub(crate) type Ops<'a> = tokio::sync::MutexGuard<'a, ()>;

#[derive(Debug)]
pub(crate) struct Inner {
    pub cfg: ProxyConfig,
    pub platform: Platform,
    pub jobs: Jobs,
    pub engine: Engine,
    /// `<state>/proxy`.
    pub dir: PathBuf,
    /// The applied nft file.
    pub nft_file: PathBuf,
    pub state: Mutex<State>,
    pub upstream: watch::Sender<Option<SocketAddr>>,
    pub ops: tokio::sync::Mutex<()>,
    /// Serialize subscription fetches without holding ops while the network is down.
    pub refresh: tokio::sync::Mutex<()>,
    /// Every delay probe goes through here (a shared cap, identical probes merged).
    pub probes: crate::probes::Probes,
    /// The 本地 SOCKS5 set last sent to the engine (`None`: not yet since f50d started).
    pub socks_sent: tokio::sync::Mutex<Option<Value>>,
}

impl Inner {
    pub fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn profile(&self) -> Profile {
        self.lock().profile.clone()
    }

    /// Publish the upstream for clients that follow the gateway. With fail-closed enabled
    /// they must keep dialing the local listener even while the engine is unavailable.
    pub fn publish_upstream(&self, st: &State) {
        let use_proxy = st.profile.enabled && (st.phase == Phase::Running || st.profile.settings.fail_closed);
        let addr = use_proxy.then(|| SocketAddr::from(([127, 0, 0, 1], self.cfg.mixed_port)));
        self.upstream.send_if_modified(|current| std::mem::replace(current, addr) != addr);
    }

    pub fn set_phase(&self, st: &mut State, phase: Phase) {
        st.phase = phase;
        self.publish_upstream(st);
    }

    pub fn ports(&self) -> Ports {
        Ports { mixed: self.cfg.mixed_port, tproxy: self.cfg.tproxy_port, mark: self.cfg.mark }
    }

    /// Changes the profile: `f` on a copy, the copy written (0600), then it is the profile.
    pub async fn commit<R>(&self, _ops: &Ops<'_>, f: impl FnOnce(&mut Profile) -> Result<R>) -> Result<R> {
        let mut next = self.profile();
        let r = f(&mut next)?;
        let data = next.to_stored()?;
        let path = self.dir.join("profile.json");
        tokio::task::spawn_blocking(move || fsx::write_atomic(&path, &data, 0o600))
            .await
            .map_err(|e| Error::failed(e.to_string()))??;
        let mut st = self.lock();
        st.profile = next;
        self.publish_upstream(&st);
        Ok(r)
    }

    /// What the engine's running instance depends on: its start request.
    pub fn engine_fingerprint(&self) -> Value {
        let p = self.profile();
        serde_json::json!(request::start(&p, self.ports()).ok())
    }

    /// What the nftables ruleset depends on: router interception, bypassed MACs, routing mode,
    /// and leading direct CIDRs of the active rule config.
    pub fn firewall_fingerprint(&self) -> Value {
        let p = self.profile();
        let (direct_v4, direct_v6) = direct_cidrs(&p);
        serde_json::json!({
            "intercept_router": p.settings.intercept_router,
            "bypass_macs": p.settings.bypass_macs,
            "routing": p.routing.as_str(),
            "direct_v4": direct_v4,
            "direct_v6": direct_v6,
        })
    }

    /// What the running proxy depends on: the start request and the firewall's settings.
    pub fn fingerprint(&self) -> Value {
        serde_json::json!({
            "engine": self.engine_fingerprint(),
            "firewall": self.firewall_fingerprint(),
        })
    }

    /// Restarts the run when it is enabled and `before` (a [`fingerprint`](Self::fingerprint)) changed, or it is
    /// not running; when only the firewall fingerprint changed while running, hot-reloads nftables without
    /// restarting the engine or flushing dnsmasq. Stops the run when disabled and still up.
    pub async fn reapply(&self, ops: &Ops<'_>, before: &Value) -> Result<()> {
        let (enabled, phase, firewall) = {
            let st = self.lock();
            (st.profile.enabled, st.phase, st.firewall)
        };
        if enabled {
            if phase != Phase::Running || self.engine_fingerprint() != before["engine"] {
                return self.apply(ops).await;
            }
            if self.firewall_fingerprint() != before["firewall"] {
                return self.reapply_firewall_only(ops).await;
            }
            return Ok(());
        }
        if !enabled && (phase != Phase::Off || firewall) {
            return self.apply(ops).await;
        }
        Ok(())
    }

    /// Atomically rewrites `inet f50_proxy` without restarting the engine, dropping active
    /// connections, or SIGHUPing `dnsmasq`.
    pub async fn reapply_firewall_only(&self, _ops: &Ops<'_>) -> Result<()> {
        let (p, blocked) = {
            let st = self.lock();
            (st.profile.clone(), st.blocked)
        };
        let spec = self.spec(&p).await;
        let text = if blocked { firewall::block_ruleset(&spec) } else { firewall::ruleset(&spec) };
        firewall::nft(&self.nft_file, &text).await?;
        tracing::info!(blocked, "proxy firewall hot-reloaded");
        Ok(())
    }

    /// Attempts a zero-drop node switch via `POST /v1/switch` without restarting the engine or
    /// SIGHUPing `dnsmasq`. Returns `false` if the switch could not be confirmed so the caller can
    /// fall back to [`reapply`](Self::reapply).
    pub async fn try_hot_switch(&self) -> bool {
        let (name, body) = {
            let st = self.lock();
            let p = &st.profile;
            let Ok(node) = request::selected(p) else { return false };
            let Ok(via) = crate::nodes::via_links(p, node) else { return false };
            let body = serde_json::json!({
                "name": node.name,
                "link": node.link,
                "via": via,
                "probe_url": p.settings.probe_url,
                "source": "selection",
            });
            (node.name.clone(), body)
        };
        let switched = self
            .engine
            .post("/v1/switch", &body, SHORT)
            .await
            .is_ok_and(|s| s["running"] == Value::Bool(true) && s["node"].as_str() == Some(name.as_str()));
        if switched {
            tracing::info!(node = %name, "proxy hot-switched node");
        } else {
            tracing::debug!(node = %name, "hot-switch unavailable, falling back to reapply");
        }
        switched
    }

    /// Brings the run to what the profile says: started (again, with the current request) or stopped.
    pub async fn apply(&self, ops: &Ops<'_>) -> Result<()> {
        let enabled = self.lock().profile.enabled;
        if !enabled {
            self.stop_all().await;
            let mut st = self.lock();
            self.set_phase(&mut st, Phase::Off);
            st.error = None;
            st.started = false;
            st.uplink = None;
            st.entry_cooldowns.clear();
            return Ok(());
        }
        self.set_phase(&mut self.lock(), Phase::Starting);
        let uplink = match Uplink::current(&self.platform, &self.cfg.lan_interface).await {
            Ok(Some(uplink)) => uplink,
            Ok(None) => {
                self.wait_for_uplink().await;
                return Ok(());
            }
            Err(e) => {
                tracing::debug!(error = %e, "cannot read the WAN path");
                return Ok(());
            }
        };
        let already_reachable = {
            let st = self.lock();
            st.firewall && !st.blocked && st.uplink.as_ref().is_some_and(|old| uplink.same_path(old))
        };
        if !already_reachable {
            self.wait_for_uplink().await;
            if !uplink.reachable().await {
                return Ok(());
            }
        }
        let result = self.start_all(ops, &uplink).await;
        let mut st = self.lock();
        match result {
            Ok(uplink) => {
                st.started = uplink.is_some();
                let phase = if st.started { Phase::Running } else { Phase::Starting };
                self.set_phase(&mut st, phase);
                st.uplink = uplink;
                st.error = None;
                st.retry_at = None;
                Ok(())
            }
            Err(e) => {
                tracing::warn!(error = %e, "the proxy did not start");
                self.set_phase(&mut st, Phase::Error);
                st.error = Some(e.message().to_owned());
                st.started = false;
                st.uplink = None;
                st.retry_at = Some(Instant::now() + RETRY_AFTER);
                Err(e)
            }
        }
    }

    pub async fn refresh_uplink(&self) -> Result<bool> {
        let uplink = Uplink::current(&self.platform, &self.cfg.lan_interface).await?;
        let mut st = self.lock();
        let same = uplink.as_ref().zip(st.uplink.as_ref()).is_some_and(|(now, old)| now.same_path(old));
        if same {
            st.uplink = uplink;
        }
        Ok(same)
    }

    pub async fn wait_for_uplink(&self) {
        let p = self.profile();
        if p.enabled && p.settings.fail_closed {
            self.firewall_block(&p).await;
        } else if self.lock().firewall {
            self.firewall_down().await;
        }
        let mut st = self.lock();
        self.set_phase(&mut st, Phase::Starting);
        st.error = None;
        st.started = false;
        st.uplink = None;
        st.entry_cooldowns.clear();
        st.retry_at = None;
    }

    async fn fail_clean(&self, p: &Profile) {
        if p.enabled && p.settings.fail_closed {
            self.stop_engine().await;
            self.firewall_block(p).await;
        } else {
            self.stop_all().await;
        }
    }

    /// The engine and its SOCKS listener must answer before routes and nft go up.
    async fn start_all(&self, ops: &Ops<'_>, uplink: &Uplink) -> Result<Option<Uplink>> {
        let (routing, id) = {
            let st = self.lock();
            (st.profile.routing, st.profile.active_config.clone())
        };
        if routing == Routing::Rule && self.prepare_config(ops, &id).await.is_err() {
            self.fail_clean(&self.profile()).await;
            return Err(Error::failed("cannot migrate the active rule config; its original text was kept"));
        }
        let p = &self.profile();
        let req = match request::start(p, self.ports()) {
            Ok(r) => r,
            Err(e) => {
                self.fail_clean(p).await;
                return Err(e);
            }
        };
        if let Err(e) = self.engine.post("/v1/start", &req, START_TIMEOUT).await {
            // the engine's old instance may be gone with the failed start: nothing may stay intercepted
            self.fail_clean(p).await;
            return Err(e.context("the proxy engine"));
        }
        if let Err(e) = self.check_mixed_listener().await {
            self.fail_clean(p).await;
            return Err(e);
        }
        let current = match Uplink::current(&self.platform, &self.cfg.lan_interface).await {
            Ok(Some(current)) if current.same_path(uplink) => current,
            _ => {
                self.stop_engine().await;
                self.wait_for_uplink().await;
                return Ok(None);
            }
        };
        if let Err(e) = firewall::routes_up().await {
            self.fail_clean(p).await;
            return Err(e.context("policy routing"));
        }
        let spec = self.spec(p).await;
        if let Err(e) = firewall::nft(&self.nft_file, &firewall::ruleset(&spec)).await {
            self.fail_clean(p).await;
            return Err(e);
        }
        {
            let mut st = self.lock();
            st.firewall = true;
            st.blocked = false;
        }
        self.flush_dns_cache().await;
        tracing::info!(node = req["name"].as_str().unwrap_or(""), routing = p.routing.as_str(), "proxy running");
        Ok(Some(current))
    }

    async fn check_mixed_listener(&self) -> Result<()> {
        let check = async {
            let addr = SocketAddr::from(([127, 0, 0, 1], self.cfg.mixed_port));
            let mut stream = TcpStream::connect(addr).await?;
            stream.write_all(&[5, 1, 0]).await?;
            let mut reply = [0; 2];
            stream.read_exact(&mut reply).await?;
            Ok::<_, std::io::Error>(reply)
        };
        match tokio::time::timeout(SHORT, check).await {
            Ok(Ok([5, 0])) => Ok(()),
            Ok(Ok(_)) => Err(Error::failed("the local SOCKS5 listener did not accept the greeting")),
            Ok(Err(e)) => Err(Error::io("the local SOCKS5 listener", &e)),
            Err(_) => Err(Error::timeout("the local SOCKS5 listener")),
        }
    }

    async fn spec(&self, p: &Profile) -> Spec {
        let (direct_v4, direct_v6) = direct_cidrs(p);
        Spec {
            lan_if: firewall::lan_interfaces(&self.platform, &self.cfg.lan_interface, &self.cfg.lan_bridge).await,
            bypass_macs: p.settings.bypass_macs.clone(),
            intercept_router: p.settings.intercept_router,
            tproxy_port: self.cfg.tproxy_port,
            mark: self.cfg.mark,
            direct_v4,
            direct_v6,
        }
    }

    /// Drop answers from the previous DNS path. A SIGHUP keeps DHCP and the listener up.
    pub(crate) async fn flush_dns_cache(&self) {
        let signal = serde_json::json!({ "name": "dnsmasq", "signal": 1 });
        if let Err(e) = self.platform.call("service", "signal", &signal).await {
            tracing::warn!(error = %e, "could not flush dnsmasq after a DNS path change");
        }
    }

    /// The interception taken down (nft, then the routes); the engine keeps running.
    pub async fn firewall_down(&self) {
        if let Err(e) = firewall::nft(&self.nft_file, &firewall::removal()).await {
            tracing::warn!(error = %e, "the proxy's nft table was not removed");
        }
        firewall::routes_down().await;
        let changed = {
            let mut st = self.lock();
            // At boot the firewall flag starts true to clean up a possible leftover table.
            // An enabled profile gets a single flush when its new interception is ready.
            let changed = st.firewall && (st.started || st.blocked || !st.profile.enabled);
            st.firewall = false;
            st.blocked = false;
            changed
        };
        if changed {
            self.flush_dns_cache().await;
        }
    }

    /// Installs the kill-switch nft ruleset and removes tproxy routes while keeping `blocked = true`.
    pub async fn firewall_block(&self, p: &Profile) {
        firewall::routes_down().await;
        let spec = self.spec(p).await;
        if let Err(e) = firewall::nft(&self.nft_file, &firewall::block_ruleset(&spec)).await {
            tracing::warn!(error = %e, "the proxy's kill-switch nft table was not installed");
        }
        let mut st = self.lock();
        st.firewall = true;
        st.blocked = true;
    }

    /// Restores normal tproxy interception and routes atomically over any kill-switch ruleset.
    pub async fn restore_tproxy(&self, p: &Profile) -> Result<()> {
        firewall::routes_up().await?;
        let spec = self.spec(p).await;
        firewall::nft(&self.nft_file, &firewall::ruleset(&spec)).await?;
        {
            let mut st = self.lock();
            st.firewall = true;
            st.blocked = false;
        }
        self.flush_dns_cache().await;
        Ok(())
    }

    async fn stop_engine(&self) {
        match self.engine.post("/v1/stop", &Value::Null, SHORT).await {
            Ok(_) => {}
            Err(e) if crate::client::is_unreachable(&e) => {}
            Err(e) => tracing::warn!(error = %e, "the proxy engine did not stop"),
        }
    }

    /// nft → rules and routes → the engine stopped. Every step runs; failures are logged.
    pub async fn stop_all(&self) {
        self.firewall_down().await;
        self.stop_engine().await;
    }

    /// The engine's status now, `None` when it does not answer.
    pub async fn engine_status(&self, timeout: Duration) -> Result<Value> {
        self.engine.get("/v1/status", timeout).await
    }

    /// Whether the engine runs a connection now.
    pub async fn engine_running(&self) -> bool {
        self.engine_status(SHORT).await.is_ok_and(|s| s["running"] == Value::Bool(true))
    }

    /// The active config checked again (the nodes changed: its groups' members, its warnings); on failure the old
    /// check stays.
    pub async fn recheck(&self, ops: &Ops<'_>) {
        let (id, pending, text) = {
            let st = self.lock();
            let c = st.profile.active();
            (c.id.clone(), c.pending_import, c.text.clone())
        };
        if pending {
            // Migration already checks the resulting YAML and saves its groups and warnings.
            let _ = self.prepare_config(ops, &id).await;
            return;
        }
        let Ok(info) = self.check_yaml(&text).await else { return };
        let r = self
            .commit(ops, |p| {
                if let Some(c) = p.configs.iter_mut().find(|c| c.id == id && c.text == text) {
                    c.info = Some(info);
                }
                Ok(())
            })
            .await;
        if let Err(e) = r {
            tracing::warn!(error = %e, "the proxy profile was not saved");
        }
    }

    pub fn record_delay(&self, name: &str, ms: Option<i64>) {
        self.lock().delays.insert(name.to_owned(), ms);
    }

    /// The engine's log level for its next start (`<state>/proxy/log_level`, read by its init script).
    pub fn write_log_level(&self, level: &str) -> Result<()> {
        fsx::write_atomic(&self.dir.join("log_level"), format!("{level}\n").as_bytes(), 0o600)
    }
}

fn direct_cidrs(p: &Profile) -> (Vec<String>, Vec<String>) {
    if p.routing != Routing::Rule {
        return (Vec::new(), Vec::new());
    }
    let config = p.active();
    if config.pending_import {
        return (Vec::new(), Vec::new());
    }
    firewall::extract_early_direct_cidrs(&config.text)
}

/// Unix seconds of an RFC 3339 time (`2026-11-16T10:00:00.123+08:00`, `…Z`), as Go encodes `time.Time`; `None` for
/// Go's zero time and anything before 1970.
pub(crate) fn rfc3339_secs(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let n = frac.bytes().take_while(u8::is_ascii_digit).count();
        rest = &frac[n..];
    }
    let offset = match rest {
        "Z" | "z" => 0,
        r if r.len() == 6 && (r.starts_with('+') || r.starts_with('-')) => {
            let sign = if r.starts_with('-') { -1 } else { 1 };
            sign * (r.get(1..3)?.parse::<i64>().ok()? * 3600 + r.get(4..6)?.parse::<i64>().ok()? * 60)
        }
        _ => return None,
    };
    // days from the civil date (Howard Hinnant's algorithm)
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let t = days * 86_400 + h * 3600 + mi * 60 + se - offset;
    u64::try_from(t).ok().filter(|t| *t > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_times() {
        assert_eq!(rfc3339_secs("2025-11-16T08:00:00Z"), Some(1_763_280_000));
        assert_eq!(rfc3339_secs("2025-11-16T16:00:00.123456789+08:00"), Some(1_763_280_000));
        assert_eq!(rfc3339_secs("2025-11-16T03:00:00-05:00"), Some(1_763_280_000));
        assert_eq!(rfc3339_secs("1970-01-01T00:00:00Z"), None);
        assert_eq!(rfc3339_secs("0001-01-01T00:00:00Z"), None, "Go's zero time");
        assert_eq!(rfc3339_secs("2024-02-29T00:00:00Z"), Some(1_709_164_800));
        assert_eq!(rfc3339_secs("yesterday"), None);
        assert_eq!(rfc3339_secs("2025-11-16T08:00:00"), None);
    }
}
