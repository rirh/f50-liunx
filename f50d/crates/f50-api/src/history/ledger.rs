//! One day of five-minute summaries. Accumulate elapsed seconds rather than sample counts.
//! The oldest bucket can straddle the rolling cutoff, so prorate only its overlapping portion.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Reading, SAMPLE_S};

const WINDOW_S: u64 = 24 * 60 * 60;
const BUCKET_S: u64 = 5 * 60;
const EVENTS: usize = 96;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct Ledger {
    last: u64,
    buckets: VecDeque<Bucket>,
    events: VecDeque<Event>,
    // The first observation after restart is a baseline, never a transition.
    #[serde(skip)]
    clock: bool,
    #[serde(skip)]
    awaiting_reconnect: bool,
    #[serde(skip)]
    proxy_unhealthy: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Event {
    at: u64,
    kind: Kind,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Disconnected,
    Reconnected,
    RatChanged,
    CellChanged,
    ProxyDown,
    ProxyRecovered,
    ThermalAlarm,
    ThermalNormal,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Mean {
    sum: f64,
    seconds: u64,
}

impl Mean {
    fn add(&mut self, value: Option<f64>, seconds: u64) {
        if let Some(value) = value.filter(|v| v.is_finite()) {
            self.sum += value * seconds as f64;
            self.seconds += seconds;
        }
    }

    fn value(&self) -> Option<f64> {
        (self.seconds > 0).then(|| (self.sum * 10.0 / self.seconds as f64).round() / 10.0)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Bucket {
    at: u64,
    first: u64,
    end: u64,
    coverage_s: u64,
    online_s: u64,
    // Keep the link counts independent of the shorter, mixed event list.
    drops: Vec<u64>,
    restores: Vec<u64>,
    traffic_s: u64,
    rx: u64,
    tx: u64,
    proxy_s: u64,
    proxy: u64,
    paired_s: u64,
    paired_wan: u64,
    paired_proxy: u64,
    rsrp: Mean,
    sinr: Mean,
    delay: Mean,
}

/// Split a counter delta without losing the remainder when an interval crosses a boundary.
fn fraction(value: u64, numerator: u64, denominator: u64) -> u64 {
    (u128::from(value) * u128::from(numerator) / u128::from(denominator)) as u64
}

impl Bucket {
    fn add(&mut self, before: &Reading, after: &Reading) {
        let start = before.at.max(self.at);
        let end = after.at.min(self.at + BUCKET_S);
        let seconds = end - start;
        let duration = after.at - before.at;
        let bytes = |v| fraction(v, end - before.at, duration) - fraction(v, start - before.at, duration);
        if self.coverage_s == 0 {
            self.first = start;
        }
        self.end = end;
        self.coverage_s += seconds;
        if before.connected {
            self.online_s += seconds;
        }
        self.rsrp.add(before.rsrp, seconds);
        self.sinr.add(before.sinr, seconds);
        self.delay.add(before.proxy.delay_ms, seconds);

        let proxy = after.proxy.diff(&before.proxy).map(bytes);
        if let Some(value) = proxy {
            self.proxy_s += seconds;
            self.proxy = self.proxy.saturating_add(value);
        }

        // Never fill a gap or a redial from a new counter, even when its value is larger.
        if before.since != after.since {
            return;
        }
        let Some((rx, tx)) = after.cellular.as_ref().zip(before.cellular.as_ref()).and_then(|(now, old)| now.diff(old))
        else {
            return;
        };
        let (rx, tx) = (bytes(rx), bytes(tx));
        self.traffic_s += seconds;
        self.rx = self.rx.saturating_add(rx);
        self.tx = self.tx.saturating_add(tx);
        if !before.wifi_client
            && !after.wifi_client
            && let Some(proxy) = proxy
        {
            self.paired_s += seconds;
            self.paired_wan = self.paired_wan.saturating_add(rx).saturating_add(tx);
            self.paired_proxy = self.paired_proxy.saturating_add(proxy);
        }
    }

    fn view(&self, cutoff: u64, total: &mut Totals) -> Value {
        let overlap = self.end - self.first.max(cutoff);
        let share = |v| fraction(v, overlap, self.end - self.first);
        let coverage = share(self.coverage_s);
        let online = share(self.online_s);
        total.coverage += coverage;
        total.online += online;
        total.disconnects += self.drops.iter().filter(|&&at| at > cutoff).count();
        total.reconnects += self.restores.iter().filter(|&&at| at > cutoff).count();
        total.traffic_s += share(self.traffic_s);
        total.rx = total.rx.saturating_add(share(self.rx));
        total.tx = total.tx.saturating_add(share(self.tx));
        total.proxy_s += share(self.proxy_s);
        total.proxy = total.proxy.saturating_add(share(self.proxy));
        total.paired_s += share(self.paired_s);
        total.paired_wan = total.paired_wan.saturating_add(share(self.paired_wan));
        total.paired_proxy = total.paired_proxy.saturating_add(share(self.paired_proxy));
        json!({
            "at": self.at, "from": self.first.max(cutoff), "until": self.end,
            "coverage_s": coverage, "online_s": online,
            "rx_bps": self.rx.checked_div(self.traffic_s), "tx_bps": self.tx.checked_div(self.traffic_s),
            "rsrp": self.rsrp.value(), "sinr": self.sinr.value(), "delay_ms": self.delay.value(),
        })
    }
}

#[derive(Default)]
struct Totals {
    coverage: u64,
    online: u64,
    disconnects: usize,
    reconnects: usize,
    traffic_s: u64,
    rx: u64,
    tx: u64,
    proxy_s: u64,
    proxy: u64,
    paired_s: u64,
    paired_wan: u64,
    paired_proxy: u64,
}

impl Ledger {
    pub(super) fn valid(&self) -> bool {
        self.buckets.len() <= (WINDOW_S / BUCKET_S + 1) as usize
            && self.events.len() <= EVENTS
            && self.buckets.iter().map(|b| b.at).is_sorted_by(|a, b| a < b)
            && self.events.iter().map(|e| e.at).is_sorted()
            && self.events.iter().all(|e| e.at <= self.last)
            && self.buckets.iter().all(|b| {
                b.at.is_multiple_of(BUCKET_S)
                    && b.at <= b.first
                    && b.first < b.end
                    && b.end <= self.last
                    && b.end - b.at <= BUCKET_S
                    && b.coverage_s <= b.end - b.first
                    && b.online_s <= b.coverage_s
                    && b.drops.iter().chain(&b.restores).all(|&at| at > b.first && at <= b.end)
                    && b.traffic_s <= b.coverage_s
                    && b.proxy_s <= b.coverage_s
                    && b.paired_s <= b.traffic_s.min(b.proxy_s)
                    && [b.rsrp.seconds, b.sinr.seconds, b.delay.seconds].iter().all(|&s| s <= b.coverage_s)
            })
    }

    fn event(&mut self, kind: Kind) {
        if let Some(bucket) = self.buckets.back_mut() {
            match kind {
                Kind::Disconnected => bucket.drops.push(self.last),
                Kind::Reconnected => bucket.restores.push(self.last),
                _ => {}
            }
        }
        if self.events.len() == EVENTS {
            let _ = self.events.pop_front();
        }
        self.events.push_back(Event { at: self.last, kind });
    }

    fn transitions(&mut self, old: &Reading, now: &Reading) {
        let redial = old.connected && now.connected && old.since != now.since;
        if old.connected && (!now.connected || redial) {
            self.event(Kind::Disconnected);
            self.awaiting_reconnect = true;
        }
        if now.connected && self.awaiting_reconnect {
            self.event(Kind::Reconnected);
            self.awaiting_reconnect = false;
        }
        if let Some((a, b)) = old.rat.zip(now.rat) {
            if a != b {
                self.event(Kind::RatChanged);
            } else if old.cell.zip(now.cell).is_some_and(|(x, y)| x != y) {
                self.event(Kind::CellChanged);
            }
        }
        if now.proxy.off {
            self.proxy_unhealthy = None;
        } else if let Some(bad) = now.proxy.unhealthy {
            match (self.proxy_unhealthy, bad) {
                (None | Some(false), true) => self.event(Kind::ProxyDown),
                (Some(true), false) => self.event(Kind::ProxyRecovered),
                _ => {}
            }
            self.proxy_unhealthy = Some(bad);
        }
        if old.heat != now.heat {
            self.event(if now.heat { Kind::ThermalAlarm } else { Kind::ThermalNormal });
        }
    }

    /// Never bridge a service restart, long scheduling gap, unsynchronised clock or NTP step.
    pub(super) fn record(&mut self, previous: Option<&Reading>, next: &Reading) -> bool {
        self.clock = next.clock;
        if !self.clock {
            return false;
        }
        let cutoff = next.at.saturating_sub(WINDOW_S);
        let rolled_back = next.at < self.last;
        if rolled_back {
            self.buckets.retain(|b| b.end <= next.at);
            let retained = self.buckets.back().map_or(0, |b| b.end);
            self.events.retain(|e| e.at <= retained);
        }
        self.last = next.at;
        let expired = self.buckets.front().is_some_and(|b| b.end <= cutoff);
        while self.buckets.front().is_some_and(|b| b.end <= cutoff) {
            let _ = self.buckets.pop_front();
        }
        while self.events.front().is_some_and(|e| e.at <= cutoff) {
            let _ = self.events.pop_front();
        }
        let Some(before) = previous.filter(|p| {
            let span = next.at.saturating_sub(p.at);
            let elapsed = next.tick.saturating_duration_since(p.tick).as_secs();
            (1..=SAMPLE_S * 3).contains(&span) && span.abs_diff(elapsed) <= 2
        }) else {
            self.awaiting_reconnect = false;
            self.proxy_unhealthy = next.proxy.unhealthy;
            return expired || rolled_back;
        };
        let mut at = before.at / BUCKET_S * BUCKET_S;
        while at < next.at {
            if self.buckets.back().is_none_or(|b| b.at != at) {
                self.buckets.push_back(Bucket { at, ..Bucket::default() });
            }
            if let Some(b) = self.buckets.back_mut() {
                b.add(before, next);
            }
            at += BUCKET_S;
        }
        self.transitions(before, next);
        true
    }

    pub(super) fn view(&self) -> Value {
        let mut total = Totals::default();
        let cutoff = self.last.saturating_sub(WINDOW_S);
        let slots: Vec<_> =
            self.buckets.iter().filter(|b| self.clock && b.end > cutoff).map(|b| b.view(cutoff, &mut total)).collect();
        let events: Vec<_> = self.events.iter().rev().filter(|e| self.clock && e.at > cutoff).collect();
        // One Node's up/down count node payload only. Bearer counters include protocol overhead,
        // so even matched intervals provide an estimate. Hide incompatible totals.
        let share = (total.paired_s > 0 && total.paired_wan > 0 && total.paired_proxy <= total.paired_wan)
            .then(|| (1000.0 * total.paired_proxy as f64 / total.paired_wan as f64).round() / 10.0);
        json!({
            "now": if self.clock { self.last } else { 0 },
            "window_s": WINDOW_S, "bucket_s": BUCKET_S, "sample_s": SAMPLE_S, "clock": self.clock,
            "coverage_s": total.coverage, "online_s": total.online,
            "disconnects": total.disconnects, "reconnects": total.reconnects,
            "traffic_s": total.traffic_s,
            "rx_bytes": (total.traffic_s > 0).then_some(total.rx),
            "tx_bytes": (total.traffic_s > 0).then_some(total.tx),
            "proxy_bytes": (total.proxy_s > 0).then_some(total.proxy),
            "proxy_share_pct": share, "paired_s": total.paired_s,
            "paired_rx_tx_bytes": (total.paired_s > 0).then_some(total.paired_wan),
            "paired_proxy_bytes": (total.paired_s > 0).then_some(total.paired_proxy),
            "slots": slots, "events": events,
        })
    }
}
