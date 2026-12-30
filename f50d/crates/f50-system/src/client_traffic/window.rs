//! Recent LAN usage. Only the administrative clients method sees MACs. The lifetime
//! ledger stays independent: reloading a counter is never a new interval of traffic.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use f50_core::{Error, Result, fsx, time::unix_now};
use serde::{Deserialize, Serialize};
use tokio::time::Instant;

use super::{Totals, Usage, is_mac};
use crate::dash::CLIENTS_MAX;

const DAY: u64 = 86_400;
const HOUR: u64 = 3_600;
const BUCKET: u64 = 300;
const SLOTS: u64 = DAY / HOUR + 1;
const CLOCK_READY: u64 = 1_577_836_800;
const MAX_PER_BUCKET: usize = 2 * CLIENTS_MAX;
const MAX_RANKED: usize = 256;
const MAX_HOUR_BYTES: u64 = 192 * 1024;

#[derive(Debug, Clone, Copy)]
pub(super) struct Stamp {
    clock: Instant,
    wall: Option<u64>,
    reset: bool,
}

impl Stamp {
    pub(super) fn now(trusted: bool) -> Self {
        let wall = trusted.then(unix_now).filter(|&at| at >= CLOCK_READY);
        Self { clock: Instant::now(), wall, reset: false }
    }

    pub(super) fn installed(trusted: bool) -> Self {
        Self { reset: true, ..Self::now(trusted) }
    }
}

#[derive(Debug, Serialize)]
struct Rate {
    upload_bytes_s: f64,
    download_bytes_s: f64,
}

#[derive(Debug, Serialize)]
pub(crate) struct TrafficWindow {
    sampled_at: Option<u64>,
    interval_ms: Option<u64>,
    rates: Option<BTreeMap<String, Rate>>,
    covered_s: u64,
    day: Option<Totals>,
    truncated: bool,
}

#[derive(Debug, Default)]
pub(super) struct Snapshot {
    sampled_at: Option<u64>,
    interval_ms: Option<u64>,
    delta: Totals,
    covered_s: u64,
    day: Totals,
}

impl Snapshot {
    pub(super) fn for_clients(&self, online: &Totals) -> TrafficWindow {
        let rates = self.interval_ms.map(|ms| {
            let seconds = ms as f64 / 1_000.0;
            online
                .keys()
                .map(|mac| {
                    let usage = self.delta.get(mac).copied().unwrap_or_default();
                    let rate = Rate {
                        upload_bytes_s: usage.upload_bytes as f64 / seconds,
                        download_bytes_s: usage.download_bytes as f64 / seconds,
                    };
                    (mac.clone(), rate)
                })
                .collect()
        });
        // Retain active but disconnected devices. Bound the ubus payload in a busy
        // network with many rotating MACs, always including the current stations.
        let mut truncated = false;
        let day = (self.covered_s > 0).then(|| {
            let mut ranked: Vec<_> = self.day.iter().collect();
            if ranked.len() > MAX_RANKED {
                ranked.sort_unstable_by_key(|(mac, u)| {
                    (std::cmp::Reverse(u.upload_bytes.saturating_add(u.download_bytes)), *mac)
                });
                truncated = ranked[MAX_RANKED..].iter().any(|(mac, _)| !online.contains_key(*mac));
                ranked.truncate(MAX_RANKED);
            }
            let mut totals: Totals = ranked.into_iter().map(|(mac, u)| (mac.clone(), *u)).collect();
            for mac in online.keys() {
                totals.entry(mac.clone()).or_insert_with(|| self.day.get(mac).copied().unwrap_or_default());
            }
            totals
        });
        TrafficWindow {
            sampled_at: self.sampled_at,
            interval_ms: self.interval_ms,
            rates,
            covered_s: self.covered_s,
            day,
            truncated,
        }
    }
}

#[derive(Debug, Default, Deserialize, Serialize)]
struct Bucket {
    end: u64,
    covered_s: u64,
    // Adjacent samples coalesce. Retain actual gaps so the rolling cutoff can fall inside one.
    spans: Vec<(u64, u64)>,
    // Only non-idle devices take space in the hourly checkpoints.
    bytes: BTreeMap<String, (u64, u64)>,
}

type Buckets = BTreeMap<u64, Bucket>;

fn portion(value: u64, seconds: u64, duration: u64) -> u64 {
    (u128::from(value) * u128::from(seconds) / u128::from(duration)) as u64
}

impl Bucket {
    fn valid(&self, start: u64) -> bool {
        if self.end <= start
            || self.end - start > BUCKET
            || self.covered_s == 0
            || self.covered_s > self.end - start
            || self.bytes.len() > MAX_PER_BUCKET
            || !self.bytes.keys().all(|mac| is_mac(mac))
        {
            return false;
        }
        let mut last = start;
        let mut covered = 0;
        for &(from, to) in &self.spans {
            if from < last || to <= from || to > self.end {
                return false;
            }
            covered += to - from;
            last = to;
        }
        last == self.end && covered == self.covered_s
    }

    fn accumulate(&self, cutoff: u64, view: &mut Snapshot) {
        let seconds: u64 = self.spans.iter().map(|&(from, to)| to.saturating_sub(from.max(cutoff))).sum();
        if seconds == 0 {
            return;
        }
        view.covered_s += seconds;
        for (mac, &(up, down)) in &self.bytes {
            let total = view.day.entry(mac.clone()).or_default();
            *total = total.add(Usage {
                upload_bytes: portion(up, seconds, self.covered_s),
                download_bytes: portion(down, seconds, self.covered_s),
            });
        }
    }
}

fn read_hour(path: &Path) -> Option<Buckets> {
    let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_HOUR_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_HOUR_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_HOUR_BYTES {
        return None;
    }
    let buckets: Buckets = serde_json::from_slice(&bytes).ok()?;
    (buckets.len() <= (HOUR / BUCKET) as usize).then_some(buckets)
}

#[derive(Debug)]
pub(super) struct History {
    dir: PathBuf,
    last: Option<(Stamp, Totals)>,
    buckets: Buckets,
    dirty: BTreeSet<u64>,
    rollback: bool,
    saved: Instant,
}

impl History {
    pub(super) fn load(dir: PathBuf) -> Self {
        let mut buckets = Buckets::new();
        for slot in 0..SLOTS {
            let path = dir.join(format!("{slot}.json"));
            let Some(hour) = read_hour(&path) else { continue };
            for (start, bucket) in hour {
                if start / HOUR % SLOTS == slot && start.is_multiple_of(BUCKET) && bucket.valid(start) {
                    buckets.insert(start, bucket);
                }
            }
        }
        Self { dir, last: None, buckets, dirty: BTreeSet::new(), rollback: false, saved: Instant::now() }
    }

    pub(super) fn observe(&mut self, stamp: Option<Stamp>, counters: &Totals) -> Option<Snapshot> {
        let Some(now) = stamp else {
            self.last = None;
            return None;
        };
        let mut view = Snapshot::default();
        // An unsynchronised boot clock can look like a plausible date before NTP.
        // Wait for the shared clock decision before pruning or dating any observations.
        if let Some(at) = now.wall {
            self.buckets.retain(|&start, b| {
                if b.end > at {
                    self.dirty.insert(start / HOUR % SLOTS);
                    self.rollback = true;
                }
                b.end <= at && b.end > at - DAY
            });
        }
        let before = self.last.replace((now, counters.clone()));
        if let Some((then, previous)) = before
            && !now.reset
            && let ms @ 1_000..=45_000 = now.clock.duration_since(then.clock).as_millis()
            && let Some(delta) = difference(&previous, counters)
        {
            view.interval_ms = Some(ms as u64);
            // Keep the rate independent of wall-clock corrections. Never bridge gaps
            // or assign the bytes before clock sync to the new wall-clock interval.
            if let (Some(start), Some(end)) = (then.wall, now.wall)
                && let Some(span @ 1..=45) = end.checked_sub(start)
                && (span * 1_000).abs_diff(ms as u64) < 2_000
            {
                self.record(start, end, &delta);
            }
            view.delta = delta;
        }
        if let Some(at) = now.wall {
            view.sampled_at = Some(at);
            for bucket in self.buckets.values() {
                bucket.accumulate(at - DAY, &mut view);
            }
        }
        Some(view)
    }

    fn record(&mut self, start: u64, end: u64, delta: &Totals) {
        // A sample can straddle a bucket or hour. Split proportionally without losing the remainder.
        let duration = end - start;
        for key in (start / BUCKET..=(end - 1) / BUCKET).map(|n| n * BUCKET) {
            let from = start.max(key);
            let to = end.min(key + BUCKET);
            let part = |value| portion(value, to - start, duration) - portion(value, from - start, duration);
            let bucket = self.buckets.entry(key).or_default();
            let added = delta.keys().filter(|mac| !bucket.bytes.contains_key(*mac)).count();
            if bucket.end > from || bucket.bytes.len() + added > MAX_PER_BUCKET {
                continue;
            }
            for (mac, usage) in delta {
                let bytes = bucket.bytes.entry(mac.clone()).or_default();
                bytes.0 = bytes.0.saturating_add(part(usage.upload_bytes));
                bytes.1 = bytes.1.saturating_add(part(usage.download_bytes));
            }
            if let Some((_, last)) = bucket.spans.last_mut()
                && *last == from
            {
                *last = to;
            } else {
                bucket.spans.push((from, to));
            }
            bucket.end = to;
            bucket.covered_s += to - from;
            self.dirty.insert(key / HOUR % SLOTS);
        }
    }

    pub(super) fn checkpoint(&mut self, stopping: bool) {
        let due = self.rollback || stopping || self.saved.elapsed() >= Duration::from_secs(BUCKET);
        if self.dirty.is_empty() || !due {
            return;
        }
        self.rollback = false;
        self.saved = Instant::now();
        // Rotate 25 hourly files, rewriting only hours with new observations.
        while let Some(&slot) = self.dirty.first() {
            if let Err(e) = self.save_hour(slot) {
                tracing::warn!(error = %e, "save client traffic window");
                break;
            }
            self.dirty.remove(&slot);
        }
    }

    fn save_hour(&self, slot: u64) -> Result<()> {
        // Persist an empty map when rolling the clock back clears a slot. Otherwise a
        // restart could resurrect measurements that belonged to a future hour.
        let buckets: BTreeMap<_, _> =
            self.buckets.iter().filter(|(at, bucket)| **at / HOUR % SLOTS == slot && bucket.covered_s > 0).collect();
        fsx::private_dir(&self.dir)?;
        let bytes = serde_json::to_vec(&buckets).map_err(|e| Error::failed(e.to_string()))?;
        let path = self.dir.join(format!("{slot}.json"));
        fsx::write_atomic(&path, &bytes, 0o600)?;
        fsx::sync_dir(&self.dir)
    }
}

fn difference(previous: &Totals, current: &Totals) -> Option<Totals> {
    // nft dynamic counters persist until table replacement. A missing key or
    // decreasing value means the two samples are not from the same counters.
    if previous.keys().any(|mac| !current.contains_key(mac)) {
        return None;
    }
    let mut delta = Totals::new();
    for (mac, usage) in current {
        let before = previous.get(mac).copied().unwrap_or_default();
        let upload_bytes = usage.upload_bytes.checked_sub(before.upload_bytes)?;
        let download_bytes = usage.download_bytes.checked_sub(before.download_bytes)?;
        if upload_bytes != 0 || download_bytes != 0 {
            delta.insert(mac.clone(), Usage { upload_bytes, download_bytes });
        }
    }
    Some(delta)
}
