//! Passive network history for the dashboard. Only aggregates and event kinds reach flash and ubus.
//! No browser, additional modem poll, external probe, raw log or client inventory is needed.

mod ledger;

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use f50_core::paths::Paths;
use f50_core::rpc::{Access, Object, Params};
use f50_core::time::unix_now;
use f50_core::{Error, Result, fsx};
use f50_data::{Data, Phase};
use f50_modem::{RadioSnapshot, Rat};
use serde_json::Value;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;
use tokio_util::sync::CancellationToken;

use self::ledger::Ledger;
use crate::Services;
use crate::samples::Samples;

const SAMPLE_S: u64 = 15;
const CHECKPOINT: Duration = Duration::from_secs(30 * 60);
const FILE: &str = "network-history.json";
const MAX_FILE: u64 = 512 * 1024;

#[derive(Debug, Clone)]
pub(crate) struct History {
    ledger: Arc<Mutex<Ledger>>,
    paths: Paths,
    data: Data,
    system: f50_system::System,
    radio: watch::Receiver<Arc<RadioSnapshot>>,
    alarm: watch::Receiver<bool>,
    objects: Arc<Vec<Object>>,
    samples: Samples,
}

impl History {
    pub(crate) fn new(s: &Services, objects: Arc<Vec<Object>>, samples: Samples) -> Self {
        Self {
            ledger: Arc::default(),
            paths: s.paths.clone(),
            data: s.data.clone(),
            system: s.system.clone(),
            radio: s.modem.snapshot(),
            alarm: s.system.heat_alarm(),
            objects,
            samples,
        }
    }

    pub(crate) fn object(&self) -> Object {
        let ledger = self.ledger.clone();
        Object::builder("f50.history")
            .method(
                "get",
                Access::Read,
                &[],
                "Rolling 24h cellular link availability, observed traffic and proxy share estimate, five-minute \
                 rates (bytes/s), radio and proxy health, and recent transitions. Timestamps in Unix seconds.",
                move |_p: Params| {
                    let snapshot = ledger.lock().unwrap_or_else(PoisonError::into_inner).clone();
                    async move { Ok(snapshot.view()) }
                },
            )
            .build()
    }

    pub(crate) async fn run(self, shutdown: CancellationToken) {
        let file = self.paths.state().join(FILE);
        match tokio::task::spawn_blocking(move || load(&file)).await {
            Ok(Ok(snapshot)) => *self.ledger.lock().unwrap_or_else(PoisonError::into_inner) = snapshot,
            Ok(Err(e)) => tracing::warn!(error = %e, "cannot read network history"),
            Err(e) => tracing::warn!(error = %e, "network history load interrupted"),
        }
        let mut every = tokio::time::interval(Duration::from_secs(SAMPLE_S));
        every.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut checkpoint = Instant::now();
        let mut previous = None;
        let mut dirty = false;
        loop {
            tokio::select! {
                () = shutdown.cancelled() => break,
                _ = every.tick() => {}
            }
            let next = tokio::select! {
                () = shutdown.cancelled() => break,
                next = self.sample() => next,
            };
            dirty |= self.ledger.lock().unwrap_or_else(PoisonError::into_inner).record(previous.as_ref(), &next);
            previous = next.clock.then_some(next);
            if dirty && checkpoint.elapsed() >= CHECKPOINT {
                dirty = !self.save().await;
                checkpoint = Instant::now();
            }
        }
        if dirty {
            self.save().await;
        }
    }

    async fn save(&self) -> bool {
        let dir = self.paths.state();
        let copy = self.ledger.lock().unwrap_or_else(PoisonError::into_inner).clone();
        let result = tokio::task::spawn_blocking(move || {
            let bytes = serde_json::to_vec(&copy).map_err(|e| Error::failed(e.to_string()))?;
            fsx::private_dir(&dir)?;
            fsx::write_atomic(&dir.join(FILE), &bytes, 0o600)?;
            fsx::sync_dir(&dir)
        })
        .await;
        match result {
            Ok(Ok(())) => return true,
            Ok(Err(e)) => tracing::warn!(error = %e, "cannot save network history"),
            Err(e) => tracing::warn!(error = %e, "network history save interrupted"),
        }
        false
    }

    async fn sample(&self) -> Reading {
        // Reuse the proxy page's local status snapshot, including its last health probe.
        let proxy = self.samples.read(&self.objects, "f50.proxy", "status", Duration::from_secs(2)).await;
        let (phase, since, device, trusted) = self.data.bearer_sample();
        let connected = phase == Phase::Connected;
        let now = unix_now();
        let clock = trusted && now >= 1_577_836_800;
        self.system.set_traffic_clock_trusted(clock);
        // Calling the modem ubus methods would keep the AT collector in its fast (watched) mode.
        let radio = self.radio.borrow().clone();
        let fresh = radio.registered && radio.taken.is_some_and(|t| t.elapsed() < Duration::from_secs(75));
        let signal = radio.signal.as_ref().filter(|_| fresh);
        Reading {
            at: now,
            tick: Instant::now(),
            clock,
            connected,
            since,
            cellular: if connected { Counters::read(&self.paths, &device) } else { None },
            // The Wi-Fi client owns a separate default route. Its marker also covers transitions
            // between association and DHCP, when attributing proxy traffic to the SIM is unsafe.
            wifi_client: self.paths.run().join("wifi-client.active").try_exists().unwrap_or(true),
            proxy: ProxyReading::from_status(&proxy["data"]),
            heat: *self.alarm.borrow(),
            rat: radio.rat.filter(|_| fresh),
            cell: if fresh { serving(&radio) } else { None },
            sinr: signal.and_then(|s| s.sinr),
            rsrp: signal.and_then(|s| s.rsrp),
        }
    }
}

fn load(file: &Path) -> Result<Ledger> {
    if !file.try_exists().map_err(|e| Error::io(file.display(), &e))? {
        return Ok(Ledger::default());
    }
    let meta = file.symlink_metadata().map_err(|e| Error::io(file.display(), &e))?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(Error::failed("invalid network history file"));
    }
    let bytes = std::fs::read(file).map_err(|e| Error::io(file.display(), &e))?;
    let ledger: Ledger = serde_json::from_slice(&bytes).map_err(|e| Error::failed(e.to_string()))?;
    if !ledger.valid() {
        return Err(Error::failed("invalid network history timeline"));
    }
    Ok(ledger)
}

// These identities are used only to detect discontinuities between two in-memory readings.
struct Reading {
    at: u64,
    tick: Instant,
    clock: bool,
    connected: bool,
    since: Option<Instant>,
    cellular: Option<Counters>,
    wifi_client: bool,
    proxy: ProxyReading,
    heat: bool,
    rat: Option<Rat>,
    cell: Option<(u64, u64)>,
    sinr: Option<f64>,
    rsrp: Option<f64>,
}

fn serving(radio: &RadioSnapshot) -> Option<(u64, u64)> {
    // Use the LTE anchor throughout NSA. A missing secondary NR reading isn't a handover.
    let (cell, channel) = match radio.rat? {
        Rat::Sa => (&radio.detail["nr"], "arfcn"),
        Rat::Lte | Rat::Nsa => (&radio.detail["lte"], "earfcn"),
        _ => return None,
    };
    Some((cell[channel].as_u64()?, cell["pci"].as_u64()?))
}

struct Counters {
    index: u64,
    rx: u64,
    tx: u64,
}

impl Counters {
    fn read(paths: &Paths, device: &str) -> Option<Self> {
        let dir = paths.sys("/sys/class/net").join(device);
        Some(Self {
            index: fsx::read_num(&dir.join("ifindex"))?,
            rx: fsx::read_num(&dir.join("statistics/rx_bytes"))?,
            tx: fsx::read_num(&dir.join("statistics/tx_bytes"))?,
        })
    }

    fn diff(&self, prev: &Self) -> Option<(u64, u64)> {
        if self.index != prev.index {
            return None;
        }
        Some((self.rx.checked_sub(prev.rx)?, self.tx.checked_sub(prev.tx)?))
    }
}

struct ProxyReading {
    off: bool,
    node: Option<String>,
    counters: Option<Counters>,
    unhealthy: Option<bool>,
    delay_ms: Option<f64>,
}

impl ProxyReading {
    fn from_status(status: &Value) -> Self {
        let state = status["state"].as_str();
        let health = &status["health"];
        let direct = status["routing"] == "direct";
        // The supervisor enters Starting while recovering an unresponsive engine.
        let failed_start = state == Some("starting") && status["error"].as_str().is_some_and(|e| !e.is_empty());
        let unhealthy = if state == Some("error") || failed_start || status["blocked"] == true {
            Some(true)
        } else if state != Some("running") {
            None
        } else {
            health["online"].as_bool().and_then(|online| {
                if !online || direct { Some(!online) } else { health["node_ok"].as_bool().map(|ok| !ok) }
            })
        };
        let delay_ms = health["delay_ms"].as_f64().filter(|v| !direct && unhealthy == Some(false) && *v > 0.0);
        let counters = match (status["since"].as_u64(), status["down"].as_u64(), status["up"].as_u64()) {
            (Some(index), Some(rx), Some(tx)) if state == Some("running") => Some(Counters { index, rx, tx }),
            _ => None,
        };
        let node = status["node"]["id"].as_str().map(str::to_owned);
        Self { off: state == Some("off"), node, counters, unhealthy, delay_ms }
    }

    fn diff(&self, prev: &Self) -> Option<u64> {
        if self.off && prev.off {
            return Some(0);
        }
        if self.node != prev.node {
            return None;
        }
        let (down, up) = self.counters.as_ref()?.diff(prev.counters.as_ref()?)?;
        down.checked_add(up)
    }
}
