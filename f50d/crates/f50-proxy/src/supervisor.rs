//! The supervisor: every 5 s it reads the engine's status and brings the run back to what the profile says.
//!
//! - Desired on and the engine not running our request (the engine restarted, f50d restarted, the first boot):
//!   wait for the WAN, then start the engine and the firewall (`Inner::apply`); after a failed start not before
//!   [`RETRY_AFTER`](crate::service::RETRY_AFTER).
//! - Desired off and anything still up: the firewall removed, `/v1/stop`.
//! - The engine not answering: the interception is taken down at once (it would black-hole the LAN), and after a
//!   few ticks its procd service is started if absent or restarted if the API times out.
//! - The 本地 SOCKS5 ports sent again when they changed or the engine lost them (`socks`).
//! - Subscriptions older than `subscription_refresh_hours` are fetched again (a failed one not more than every
//!   30 minutes).
//! - Auto failover (one-node's `failover.rs`): the engine's health says the network is up and the selected node
//!   down (two missed checks in a row, the engine's own rule): the other nodes of the same subscription (the local
//!   nodes for a local one) are probed in parallel. Require two separate forwarding successes.
//!   The next attempt waits 30 s after a switch and 10 s when none answered.

use std::collections::HashMap;
use std::time::Duration;

use f50_core::{Code, time::unix_now};
use f50_platform::services::Action;
use serde_json::Value;
use tokio::task::JoinSet;
use tokio::time::{Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use crate::Proxy;
use crate::client::is_unreachable;
use crate::nodes::{self, Candidate};
use crate::probes::PROBE_CONCURRENCY;
use crate::profile::{DEFAULT_RULE_SETS, Node, Profile, Routing, Subscription};
use crate::request;
use crate::service::{Phase, SHORT};

/// Ticks without an answer before starting or restarting the engine's service.
const UNREACHABLE_TICKS: u32 = 2;
/// Minimum time between service recovery attempts.
const SERVICE_START_EVERY: Duration = Duration::from_secs(300);
const REFRESH_RETRY_SECS: u64 = 1800;
const AUTH_REFRESH_RETRY_SECS: u64 = 300;
const FAILOVER_PROBE_WAIT: Duration = Duration::from_secs(10);
const FAILOVER_CONFIRM_AFTER: Duration = Duration::from_secs(2);
// Let an already running second probe finish a close race. Never start
// another wave or extend the overall deadline once we have a usable exit.
const RELAY_TIE_WAIT: Duration = Duration::from_millis(60);
const RELAY_TIE_MS: i64 = 30;
const ENTRY_COOLDOWN: Duration = Duration::from_secs(90);
const FAILOVER_AFTER_SWITCH: Duration = Duration::from_secs(30);
const FAILOVER_AFTER_NONE: Duration = Duration::from_secs(10);

#[derive(Debug)]
struct Watch {
    unreachable: u32,
    timeouts: u32,
    service_started: Option<Instant>,
    /// The last refresh attempt of each subscription (Unix seconds).
    refresh_tried: HashMap<String, u64>,
    /// A partial recovery must never postpone the next complete refresh.
    auth_tried: HashMap<String, Instant>,
    failover_after: Instant,
    candidate_offset: usize,
    failover: JoinSet<Option<Instant>>,
}

pub(crate) async fn run(proxy: Proxy, shutdown: CancellationToken) {
    let mut tick = tokio::time::interval(proxy.inner.cfg.supervise_every);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut w = Watch {
        unreachable: 0,
        timeouts: 0,
        service_started: None,
        refresh_tried: HashMap::new(),
        auth_tried: HashMap::new(),
        failover_after: Instant::now(),
        candidate_offset: 0,
        failover: JoinSet::new(),
    };
    loop {
        tokio::select! {
            () = shutdown.cancelled() => return,
            _ = tick.tick() => {}
        }
        let step = async {
            once(&proxy, &mut w).await;
            if w.unreachable == 0
                && let Err(e) = proxy.inner.sync_socks(false).await
            {
                tracing::debug!(error = %e, "local SOCKS5 ports not synced");
            }
            if w.failover.is_empty() {
                refresh_due(&proxy, &mut w).await;
            }
        };
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = step => {}
        }
    }
}

async fn once(proxy: &Proxy, w: &mut Watch) {
    if let Some(Ok(Some(after))) = w.failover.try_join_next() {
        w.failover_after = after;
    }
    let inner = &proxy.inner;
    // a change under way holds ops: this tick leaves it alone
    let Ok(ops) = inner.ops.try_lock() else { return };
    let status = inner.engine_status(SHORT).await;
    let (enabled, phase, started, firewall, blocked, retry_at, profile) = {
        let st = inner.lock();
        (st.profile.enabled, st.phase, st.started, st.firewall, st.blocked, st.retry_at, st.profile.clone())
    };
    let status = match status {
        Ok(s) => {
            w.unreachable = 0;
            w.timeouts = 0;
            s
        }
        Err(e) => {
            w.unreachable = w.unreachable.saturating_add(1);
            w.timeouts = if e.code() == Code::Timeout { w.timeouts.saturating_add(1) } else { 0 };
            if enabled && profile.settings.fail_closed {
                if !blocked {
                    tracing::warn!(error = %e, "the proxy engine stopped answering: kill-switch blocking WAN traffic");
                    inner.firewall_block(&profile).await;
                }
            } else if firewall {
                if started {
                    tracing::warn!(error = %e, "the proxy engine stopped answering: interception removed");
                }
                inner.firewall_down().await;
            }
            {
                let mut st = inner.lock();
                st.started = false;
                if st.profile.enabled && st.phase == Phase::Running {
                    inner.set_phase(&mut st, Phase::Starting);
                }
            }
            if w.timeouts >= UNREACHABLE_TICKS {
                recover_service(proxy, w, Action::Restart).await;
            } else if w.unreachable >= UNREACHABLE_TICKS && is_unreachable(&e) {
                recover_service(proxy, w, Action::Start).await;
            }
            return;
        }
    };
    let running = status["running"] == Value::Bool(true);
    if enabled {
        if running && started && phase == Phase::Running {
            match inner.refresh_uplink().await {
                Ok(true) => {
                    if profile.settings.fail_closed {
                        if fail_closed_down(&profile, &status) {
                            if !blocked {
                                tracing::warn!("selected node unavailable: kill-switch blocking WAN traffic");
                                inner.firewall_block(&profile).await;
                            }
                        } else if blocked {
                            tracing::info!("selected node recovered: restoring proxy interception");
                            if let Err(e) = inner.restore_tproxy(&profile).await {
                                tracing::warn!(error = %e, "could not restore tproxy after kill-switch");
                            }
                        }
                        return;
                    }
                    if blocked && let Err(e) = inner.restore_tproxy(&profile).await {
                        tracing::warn!(error = %e, "could not restore tproxy interception");
                    }
                    if !node_down(&status) {
                        w.candidate_offset = 0;
                        return;
                    }
                    if !w.failover.is_empty() {
                        return;
                    }
                    // Use the same slot for recovery and failover. An already due full refresh
                    // runs at the end of this tick instead of racing a second fetch.
                    let now = unix_now();
                    if let Some((sub, node)) = recovery_source(&profile, &status)
                        && now >= 1_000_000_000
                    {
                        let hours = u64::from(profile.settings.subscription_refresh_hours);
                        let elapsed = now.saturating_sub(w.refresh_tried.get(&sub.id).copied().unwrap_or(0));
                        if full_refresh_due(sub, hours, now, elapsed) {
                            return;
                        }
                        if elapsed >= AUTH_REFRESH_RETRY_SECS
                            && w.auth_tried
                                .get(&sub.id)
                                .is_none_or(|t| t.elapsed().as_secs() >= AUTH_REFRESH_RETRY_SECS)
                        {
                            w.auth_tried.insert(sub.id.clone(), Instant::now());
                            let (proxy, sub, node) = (proxy.clone(), sub.clone(), node.clone());
                            w.failover.spawn(async move { recover_reality(&proxy, sub, node, status).await });
                            return;
                        }
                    }
                    if profile.settings.auto_failover && Instant::now() >= w.failover_after {
                        let proxy = proxy.clone();
                        let offset = w.candidate_offset;
                        // The deadline may only allow one full batch of slow probes.
                        w.candidate_offset = offset.wrapping_add(PROBE_CONCURRENCY);
                        w.failover.spawn(async move { failover(&proxy, &status, offset).await });
                    }
                    return;
                }
                Ok(false) => {
                    tracing::info!("WAN path changed: waiting to restore proxy interception");
                    inner.wait_for_uplink().await;
                }
                Err(e) => {
                    tracing::debug!(error = %e, "cannot read the WAN path");
                    return;
                }
            }
        }
        if retry_at.is_none_or(|t| Instant::now() >= t) {
            let _ = inner.apply(&ops).await;
        }
    } else if running || firewall || phase != Phase::Off {
        let _ = inner.apply(&ops).await;
    }
}

async fn recover_service(proxy: &Proxy, w: &mut Watch, action: Action) {
    if w.service_started.is_some_and(|t| t.elapsed() < SERVICE_START_EVERY) {
        return;
    }
    w.service_started = Some(Instant::now());
    let services = proxy.inner.platform.services();
    let name = proxy.inner.cfg.service.as_str();
    if !services.installed(name) {
        tracing::debug!("the proxy engine's service is not installed");
        return;
    }
    tracing::warn!(action = action.as_str(), "the proxy engine does not answer: recovering its service");
    services.run_logged(name, action).await;
}

fn full_refresh_due(sub: &Subscription, hours: u64, now: u64, elapsed: u64) -> bool {
    now.saturating_sub(sub.updated_at.unwrap_or(0)) >= hours * 3600 && elapsed >= REFRESH_RETRY_SECS
}

async fn refresh_due(proxy: &Proxy, w: &mut Watch) {
    let now = unix_now();
    let due: Vec<(String, String)> = {
        let st = proxy.inner.lock();
        let hours = u64::from(st.profile.settings.subscription_refresh_hours);
        if hours == 0 || now < 1_000_000_000 {
            // never, or the clock is not set yet (every subscription would look ancient)
            return;
        }
        st.profile
            .subscriptions
            .iter()
            .filter(|s| !s.url.is_empty())
            .filter(|s| {
                let elapsed = now.saturating_sub(w.refresh_tried.get(&s.id).copied().unwrap_or(0));
                full_refresh_due(s, hours, now, elapsed)
            })
            .map(|s| (s.id.clone(), s.url.clone()))
            .collect()
    };
    for (id, url) in due {
        w.refresh_tried.insert(id.clone(), now);
        match proxy.refresh_one(&id, &url).await {
            Ok(_) => tracing::info!(subscription = %id, "subscription refreshed"),
            Err(e) => tracing::warn!(subscription = %id, error = %e, "subscription refresh failed"),
        }
    }
}

/// The Go engine opens a temporary chain per health request. Let the first
/// request finish and release its shared slot before trying a fresh connection.
/// The second wave only runs if the alternatives outside cooldown all failed.
async fn first_available(
    proxy: &Proxy,
    current: &Candidate,
    url: &str,
    ready: Vec<Candidate>,
    cooling: Vec<Candidate>,
) -> Option<(Candidate, i64)> {
    let mut candidates = ready.into_iter();
    let mut fallback = Some(cooling.into_iter());
    let mut set = JoinSet::new();
    let mut deadline = Instant::now() + FAILOVER_PROBE_WAIT;
    let mut best: Option<(Candidate, i64)> = None;
    while Instant::now() < deadline {
        if !can_probe(&proxy.inner.lock(), &current.id, current, url) {
            return None;
        }
        if best.is_some() && set.is_empty() {
            break;
        }
        if candidates.len() == 0 && set.is_empty() {
            candidates = fallback.take()?;
        }
        let slots = if best.is_some() { 0 } else { PROBE_CONCURRENCY - set.len() };
        for c in candidates.by_ref().take(slots) {
            let inner = proxy.inner.clone();
            let selected = current.id.clone();
            let body = request::probe_body(&c.link, &c.via, "health", url);
            set.spawn(async move {
                if inner.probes.ms(&inner.engine, &body).await.is_none() {
                    return Some((c, None, false));
                }
                tokio::time::sleep(FAILOVER_CONFIRM_AFTER).await;
                {
                    let st = inner.lock();
                    if !can_probe(&st, &selected, &c, body["url"].as_str()?) {
                        return None;
                    }
                }
                let ms = inner.probes.ms(&inner.engine, &body).await;
                Some((c, ms, true))
            });
        }
        let Ok(Some(r)) = tokio::time::timeout_at(deadline, set.join_next()).await else { break };
        let Ok(Some((c, ms, rechecked))) = r else { continue };
        {
            let mut st = proxy.inner.lock();
            if !can_probe(&st, &current.id, &c, url) {
                continue;
            }
            st.delays.insert(c.name.clone(), ms);
            if ms.is_some() {
                st.entry_cooldowns.remove(&c.entry);
            } else if rechecked {
                st.entry_cooldowns.insert(c.entry.clone(), Instant::now() + ENTRY_COOLDOWN);
                tracing::warn!(node = %c.name, "failover: forwarding confirmation failed");
            }
        }
        if let Some(ms) = ms {
            if c.udp_relay {
                if best.as_ref().is_none_or(|(_, fastest)| ms <= fastest.saturating_add(RELAY_TIE_MS)) {
                    return Some((c, ms));
                }
            } else if best.as_ref().is_none_or(|(_, fastest)| ms < *fastest) {
                best = Some((c, ms));
                deadline = deadline.min(Instant::now() + RELAY_TIE_WAIT);
            }
        }
    }
    best
}

pub(crate) fn fail_closed_down(p: &Profile, status: &Value) -> bool {
    if p.routing == Routing::Direct {
        return false;
    }
    let health = &status["health"];
    status["running"] == Value::Bool(true)
        && health.is_object()
        && (health["online"] == Value::Bool(false) || health["node_ok"] == Value::Bool(false))
}

fn node_down(status: &Value) -> bool {
    let health = &status["health"];
    status["running"] == Value::Bool(true)
        && health["online"] == Value::Bool(true)
        && health["recovering"] != Value::Bool(true)
        && health["node_ok"] == Value::Bool(false)
}

/// Identity failures may be caused by a stale listener address. Only One Node's own
/// subscription API can supply a replacement, never a local node or another provider.
fn recovery_source<'a>(p: &'a Profile, status: &Value) -> Option<(&'a Subscription, &'a Node)> {
    if !p.enabled
        || p.routing == Routing::Direct
        || p.settings.fail_closed
        || p.settings.subscription_refresh_hours == 0
        || !node_down(status)
        || status["health"]["reality_auth_failed"] != Value::Bool(true)
        || status["run_id"].as_str()?.is_empty()
    {
        return None;
    }
    let selected = request::selected(p).ok()?;
    if selected.via.is_some()
        || status["node"].as_str() != Some(selected.name.as_str())
        || status["kind"].as_str() != Some(selected.kind.as_str())
        || !reality(selected)
    {
        return None;
    }
    let sub = p.subscriptions.iter().find(|s| s.nodes.iter().any(|n| n.id == selected.id))?;
    let api = DEFAULT_RULE_SETS.strip_suffix("rules/")?;
    let token = sub.url.strip_prefix(api)?.strip_prefix("sub/")?.split(['?', '#']).next()?;
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) {
        return None;
    }
    Some((sub, selected))
}

fn reality(node: &Node) -> bool {
    matches!(node.protocol.as_str(), "onlink" | "vless")
        && node
            .link
            .split('#')
            .next()
            .and_then(|s| s.split_once('?'))
            .is_some_and(|(_, query)| query.split('&').any(|item| item == "security=reality"))
}

/// Repair existing links in place. A missing or ambiguous name must not pick another
/// node, reorder IDs, break a configured chain or discard a local SOCKS listener.
async fn recover_reality(proxy: &Proxy, original: Subscription, selected: Node, status: Value) -> Option<Instant> {
    let inner = &proxy.inner;
    let _refresh = inner.refresh.try_lock().ok()?;
    let unchanged = |snapshot: &Value| {
        let st = inner.lock();
        st.phase == Phase::Running
            && st.started
            && !st.blocked
            && snapshot["run_id"] == status["run_id"]
            && recovery_source(&st.profile, snapshot) == Some((&original, &selected))
    };
    if !unchanged(&status) {
        return None;
    }
    let Ok(fetched) = proxy.fetch(&original.url).await else {
        tracing::warn!("could not refresh the selected One Node subscription after a REALITY failure");
        return None;
    };
    let mut fresh: HashMap<String, Option<Node>> = HashMap::with_capacity(fetched.nodes.len());
    for node in fetched.nodes {
        fresh.entry(node.name.clone()).and_modify(|v| *v = None).or_insert(Some(node));
    }
    let replacement = fresh.get(&selected.name)?.as_ref()?;
    if !replacement.usable()
        || replacement.protocol != selected.protocol
        || !reality(replacement)
        || replacement.link == selected.link
        || !unchanged(&status)
    {
        return None;
    }

    // Probe the exact replacement before touching flash or the running proxy.
    let url = inner.lock().profile.settings.probe_url.clone();
    let body = request::probe_body(&replacement.link, &[], "url", &url);
    let probe = inner.probes.run(&inner.engine, &body).await.ok()?;
    if probe["ms"].as_i64().is_none_or(|ms| ms <= 0) {
        return None;
    }
    let ops = inner.ops.lock().await;
    let latest = inner.engine_status(SHORT).await.ok()?;
    if !unchanged(&latest) {
        return None;
    }
    let before = inner.fingerprint();
    let saved = inner
        .commit(&ops, |p| {
            let sub = p
                .subscriptions
                .iter_mut()
                .find(|s| s.id == original.id)
                .ok_or_else(|| f50_core::Error::not_found("subscription"))?;
            for old in &mut sub.nodes {
                let Some(Some(mut new)) = fresh.remove(&old.name) else { continue };
                if old.protocol != new.protocol || !new.usable() || !reality(old) || !reality(&new) {
                    continue;
                }
                new.id = std::mem::take(&mut old.id);
                new.via = old.via.take();
                new.local_socks = old.local_socks;
                *old = new;
            }
            Ok(())
        })
        .await;
    if saved.is_err() {
        tracing::warn!("could not save the refreshed One Node links");
        return None;
    }
    if inner.reapply(&ops, &before).await.is_err() {
        tracing::warn!("could not restart the proxy with the refreshed One Node links");
    }
    Some(Instant::now() + FAILOVER_AFTER_SWITCH)
}

fn same_node(p: &Profile, candidate: &Candidate) -> bool {
    p.node(&candidate.id).filter(|n| n.usable()).and_then(|n| nodes::candidate(p, n)).as_ref() == Some(candidate)
}

fn can_probe(st: &crate::service::State, selected: &str, pick: &Candidate, url: &str) -> bool {
    let p = &st.profile;
    st.started
        && st.phase == Phase::Running
        && !st.blocked
        && p.enabled
        && p.routing != Routing::Direct
        && p.settings.auto_failover
        && !p.settings.fail_closed
        && p.settings.probe_url == url
        && p.selected.as_deref() == Some(selected)
        && same_node(p, pick)
}

async fn failover(proxy: &Proxy, status: &Value, offset: usize) -> Option<Instant> {
    let (current, ready, cooling, url) = {
        let mut st = proxy.inner.lock();
        let p = &st.profile;
        let current = nodes::candidate(p, request::selected(p).ok()?)?;
        let url = p.settings.probe_url.clone();
        if status["node"].as_str() != Some(current.name.as_str()) || !can_probe(&st, &current.id, &current, &url) {
            return None;
        }
        let mut others = nodes::candidates(p, &current.id, &st.delays);
        let now = Instant::now();
        st.entry_cooldowns.retain(|_, until| *until > now);
        st.entry_cooldowns.insert(current.entry.clone(), now + ENTRY_COOLDOWN);
        st.delays.insert(current.name.clone(), None);
        let failed = |c: &Candidate| st.delays.get(&c.name).is_some_and(|ms| ms.is_none_or(|v| v <= 0));
        let available = |c: &Candidate| !st.entry_cooldowns.contains_key(&c.entry);
        // Do not let previously failed nodes fill every slot while an untried
        // sibling of the active node has its cooldown renewed every round.
        let defer = others.iter().any(|c| available(c) && !failed(c));
        if others.len() > PROBE_CONCURRENCY && others.iter().all(failed) {
            let start = offset % others.len();
            others.rotate_left(start);
        }
        // Keep the distinct-entry ordering. Reserve a place in the first
        // concurrent batch for a different transport when one is available.
        let (mut ready, mut cooling): (Vec<_>, Vec<_>) = others.into_iter().partition(|c| !defer || available(c));
        if let Some(index) =
            ready.iter().position(|c| c.entry.prefers_udp() != current.entry.prefers_udp() && !failed(c))
            && index >= PROBE_CONCURRENCY
        {
            ready[PROBE_CONCURRENCY - 1..=index].rotate_right(1);
        }
        ready.truncate(nodes::MAX_CANDIDATES);
        cooling.truncate(nodes::MAX_CANDIDATES - ready.len());
        (current, ready, cooling, url)
    };
    if ready.is_empty() && cooling.is_empty() {
        return Some(Instant::now() + FAILOVER_AFTER_NONE);
    }
    tracing::warn!(node = %current.name, ready = ready.len(), cooling = cooling.len(), "failover: checking alternatives");
    let Some((pick, ms)) = first_available(proxy, &current, &url, ready, cooling).await else {
        tracing::warn!(node = %current.name, "failover: no alternative confirmed in time; staying");
        return Some(Instant::now() + FAILOVER_AFTER_NONE);
    };

    let ops = proxy.inner.ops.lock().await;
    {
        let st = proxy.inner.lock();
        if !can_probe(&st, &current.id, &pick, &url) || !same_node(&st.profile, &current) {
            return None;
        }
    }
    let latest = proxy.inner.engine_status(SHORT).await.ok()?;
    if !node_down(&latest)
        || latest["node"] != status["node"]
        || latest["since"] != status["since"]
        || latest["run_id"] != status["run_id"]
        || latest["health"]["since"] != status["health"]["since"]
        || latest["health"]["reality_auth_failed"] != status["health"]["reality_auth_failed"]
    {
        return None;
    }
    let saved = proxy
        .inner
        .commit(&ops, |p| {
            p.selected = Some(pick.id.clone());
            Ok(())
        })
        .await;
    match saved {
        Ok(()) => {
            // Only the selected outbound changed. A hot switch keeps the
            // transparent listener, direct flows and named routes running.
            let body = serde_json::json!({
                "name": pick.name, "link": pick.link, "via": pick.via, "probe_url": url, "source": "failover",
            });
            let switched = proxy.inner.engine.post("/v1/switch", &body, SHORT).await.is_ok_and(|s| {
                s["running"] == Value::Bool(true)
                    && s["node"].as_str() == Some(pick.name.as_str())
                    && s["run_id"] == latest["run_id"]
            });
            if switched {
                proxy.inner.flush_dns_cache().await;
            } else {
                tracing::warn!("failover: hot switch unconfirmed, reapplying the saved selection");
                if let Err(e) = proxy.inner.apply(&ops).await {
                    tracing::warn!(error = %e, "failover: the proxy did not restart on the new node");
                    return Some(Instant::now() + FAILOVER_AFTER_NONE);
                }
                if !proxy.inner.lock().started {
                    return None;
                }
            }
            tracing::warn!(from = %current.name, to = %pick.name, ms, udp_relay = pick.udp_relay, "failover: switched node");
        }
        Err(e) => {
            tracing::warn!(error = %e, "failover: the new selection was not saved");
            return Some(Instant::now() + FAILOVER_AFTER_NONE);
        }
    }
    Some(Instant::now() + FAILOVER_AFTER_SWITCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, name: &str, server: &str) -> Node {
        Node {
            id: id.into(),
            name: name.into(),
            server: server.into(),
            link: format!("onlink://{id}"),
            ..Node::default()
        }
    }

    #[test]
    fn failover_candidates_prefer_distinct_entries_then_latency_then_untested_then_failed() {
        let mut p = Profile::default();
        p.subscriptions.push(Subscription {
            id: "s1".into(),
            name: "sub".into(),
            nodes: vec![
                node("s1-1", "active", "a.example.com"),
                node("s1-2", "same-fast", "a.example.com"),
                node("s1-3", "distinct-untested", "b.example.com"),
                node("s1-4", "distinct-slow", "c.example.com"),
                node("s1-5", "distinct-fast", "d.example.com"),
                node("s1-6", "distinct-failed", "e.example.com"),
                node("s1-7", "distinct-zero", "f.example.com"),
                node("s1-8", "same-tie", "a.example.com"),
                node("s1-9", "distinct-tie", "g.example.com"),
            ],
            ..Subscription::default()
        });
        let delays = HashMap::from([
            ("same-fast".to_owned(), Some(20)),
            ("distinct-slow".to_owned(), Some(90)),
            ("distinct-fast".to_owned(), Some(35)),
            ("distinct-failed".to_owned(), None),
            ("distinct-zero".to_owned(), Some(0)),
            ("same-tie".to_owned(), Some(35)),
            ("distinct-tie".to_owned(), Some(35)),
        ]);

        let others = nodes::candidates(&p, "s1-1", &delays);
        let names: Vec<&str> = others.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "distinct-fast",
                "distinct-tie",
                "distinct-slow",
                "distinct-untested",
                "same-fast",
                "same-tie",
                "distinct-failed",
                "distinct-zero",
            ]
        );
    }
}
