//! Standard CA-based HTTP/HTTPS packet capture controller (`f50.capture`) on the F50.
//!
//! Coordinates the `f50-capture` loopback engine (`127.0.0.1:17893`), persistent configuration
//! (`<state>/capture/config.json`), atomic nftables transparent redirection (`table inet f50_capture`),
//! and optional upstream chaining through `f50-proxy` without taking a crate dependency on `f50-proxy`.

mod api;
mod client;
pub mod config;
mod firewall;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::Duration;

use f50_core::rpc::Object;
use f50_core::{Error, Result, fsx};
use f50_platform::Platform;
use f50_platform::services::Action;
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

pub use config::CaptureConfig;

use crate::client::Engine;
use crate::config::ConfigPatch;
use crate::firewall::{PROXY_MARK, Spec};

const DEFAULT_API: SocketAddr = SocketAddr::new(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST), 17893);
const DEFAULT_LAN_INTERFACE: &str = "lan";
const DEFAULT_LAN_BRIDGE: &str = "br-lan";
const DEFAULT_SERVICE: &str = "f50-capture";

const SHORT: Duration = Duration::from_secs(5);
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);
const START_TIMEOUT: Duration = Duration::from_secs(15);
const REPLAY_TIMEOUT: Duration = Duration::from_secs(30);
const ENGINE_BOOT_WAIT: Duration = Duration::from_secs(5);
const ENGINE_BOOT_STEP: Duration = Duration::from_millis(250);
const UPSTREAM_RETRY: Duration = Duration::from_secs(5);

/// Callback returning the running local proxy URL (e.g. `http://127.0.0.1:17890`), or `None`.
pub type LocalProxy = Arc<dyn Fn() -> Option<String> + Send + Sync>;

#[derive(Debug)]
struct State {
    config: CaptureConfig,
    enabled: bool,
    firewall: bool,
    error: Option<String>,
    upstream: Option<watch::Receiver<Option<SocketAddr>>>,
}

struct Inner {
    platform: Platform,
    engine: Engine,
    config_path: PathBuf,
    nft_file: PathBuf,
    lan_interface: String,
    lan_bridge: String,
    service: String,
    state: Mutex<State>,
    ops: tokio::sync::Mutex<()>,
    local_proxy: Arc<RwLock<Option<LocalProxy>>>,
}

impl std::fmt::Debug for Inner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Inner")
            .field("engine", &self.engine)
            .field("config_path", &self.config_path)
            .field("nft_file", &self.nft_file)
            .field("service", &self.service)
            .finish_non_exhaustive()
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn current_local_proxy(&self) -> Option<String> {
        let guard = self.local_proxy.read().unwrap_or_else(PoisonError::into_inner);
        guard.as_ref().and_then(|f| f())
    }

    fn upstream_proxy(&self, use_proxy: bool) -> String {
        if !use_proxy {
            return String::new();
        }
        // A fail-closed proxy can require SOCKS before it is ready to serve requests.
        if let Some(rx) = &self.lock().upstream {
            return rx.borrow().map(|addr| format!("socks5h://{addr}")).unwrap_or_default();
        }
        self.current_local_proxy().unwrap_or_default()
    }

    fn start_payload(&self, cfg: &CaptureConfig) -> Value {
        json!({
            "mode": cfg.mode,
            "transparent_port": cfg.transparent_port,
            "explicit_port": cfg.explicit_port,
            "mitm_https": cfg.mitm_https,
            "ports": cfg.ports,
            "host_filter": cfg.host_filter,
            "max_flows": cfg.max_flows,
            "max_body_bytes": cfg.max_body_bytes,
            "upstream_proxy": self.upstream_proxy(cfg.use_proxy),
        })
    }

    /// Called with ops held. A start or a second transition may have already applied this route.
    async fn sync_upstream(&self, use_proxy: bool) -> Result<()> {
        let status = self.engine.get("/v1/health", STATUS_TIMEOUT).await?;
        let upstream = self.upstream_proxy(use_proxy);
        if status["upstream_proxy"].as_str().unwrap_or_default() != upstream {
            self.engine.post("/v1/upstream", &json!({ "upstream_proxy": upstream }), SHORT).await?;
        }
        Ok(())
    }

    async fn ensure_engine_running(&self) -> Result<()> {
        match self.engine.get("/v1/health", STATUS_TIMEOUT).await {
            Ok(_) => return Ok(()),
            Err(e) if client::is_unreachable(&e) => {}
            Err(e) => return Err(e),
        }

        if self.platform.services().installed(&self.service) {
            self.platform.services().run(&self.service, Action::Start).await?;
        } else {
            return Err(Error::failed("the capture engine is not running and its init service is not installed"));
        }

        let deadline = tokio::time::Instant::now() + ENGINE_BOOT_WAIT;
        loop {
            match self.engine.get("/v1/health", STATUS_TIMEOUT).await {
                Ok(_) => return Ok(()),
                Err(e) if client::is_unreachable(&e) => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(e);
                    }
                    tokio::time::sleep(ENGINE_BOOT_STEP).await;
                }
                Err(e) => return Err(e),
            }
        }
    }

    async fn apply_firewall(&self, cfg: &CaptureConfig) -> Result<()> {
        if cfg.wants_transparent() {
            let spec = Spec {
                lan_if: firewall::lan_interfaces(&self.platform, &self.lan_interface, &self.lan_bridge).await,
                target_macs: cfg.target_macs.clone(),
                ports: cfg.ports.clone(),
                transparent_port: cfg.transparent_port,
                block_quic: cfg.block_quic,
                mark: PROXY_MARK,
            };
            firewall::nft(&self.nft_file, &firewall::ruleset(&spec)).await?;
            self.lock().firewall = true;
        } else {
            self.firewall_down().await;
        }
        Ok(())
    }

    async fn firewall_down(&self) {
        if let Err(e) = firewall::remove(&self.nft_file).await {
            tracing::warn!(error = %e, "the capture nft table was not removed");
        }
        self.lock().firewall = false;
    }

    async fn stop_engine_best_effort(&self) {
        match self.engine.post("/v1/stop", &json!({}), SHORT).await {
            Ok(_) => {}
            Err(e) if client::is_unreachable(&e) => {}
            Err(e) => tracing::warn!(error = %e, "the capture engine did not stop"),
        }
    }
}

/// The capture service. Cheap to clone.
#[derive(Debug, Clone)]
pub struct Capture {
    inner: Arc<Inner>,
}

impl Capture {
    /// Initializes persistent capture storage and token, and registers shutdown cleanup on `tracker`.
    pub fn start(
        cfg: CaptureConfig,
        platform: Platform,
        tracker: &TaskTracker,
        shutdown: CancellationToken,
    ) -> Result<Capture> {
        let paths = platform.paths().clone();
        let dir = paths.state().join("capture");
        fsx::private_dir(&dir)?;
        let (token, made) = client::ensure_token(&dir.join("token"))?;
        if made {
            tracing::info!("the capture engine's token was made");
        }
        let config_path = dir.join("config.json");
        let loaded = config::load(&config_path, cfg);

        let inner = Arc::new(Inner {
            engine: Engine::new(DEFAULT_API, token),
            nft_file: paths.run().join("capture.nft"),
            platform,
            config_path,
            lan_interface: DEFAULT_LAN_INTERFACE.to_owned(),
            lan_bridge: DEFAULT_LAN_BRIDGE.to_owned(),
            service: DEFAULT_SERVICE.to_owned(),
            state: Mutex::new(State {
                config: loaded,
                enabled: false,
                // Remove any leftover table from an earlier f50d instance on first stop/shutdown.
                firewall: true,
                error: None,
                upstream: None,
            }),
            ops: tokio::sync::Mutex::new(()),
            local_proxy: Arc::new(RwLock::new(None)),
        });

        let capture = Capture { inner };
        let on_shutdown = capture.clone();
        tracker.spawn(async move {
            shutdown.cancelled().await;
            on_shutdown.shutdown().await;
        });
        Ok(capture)
    }

    /// Registers a callback that supplies the local proxy URL when `f50-proxy` is running.
    pub fn set_local_proxy(&self, f: LocalProxy) {
        let mut guard = self.inner.local_proxy.write().unwrap_or_else(PoisonError::into_inner);
        *guard = Some(f);
    }

    /// Keep an active capture in sync even when the web console is closed. Only route changes
    /// contact the engine, and they never restart listeners or touch the firewall.
    pub fn follow_proxy(
        &self,
        mut upstream: watch::Receiver<Option<SocketAddr>>,
        tracker: &TaskTracker,
        shutdown: CancellationToken,
    ) {
        self.inner.lock().upstream = Some(upstream.clone());
        let inner = self.inner.clone();
        tracker.spawn(async move {
            let mut retry = false;
            loop {
                tokio::select! {
                    _ = shutdown.cancelled() => return,
                    changed = upstream.changed() => if changed.is_err() { return },
                    _ = tokio::time::sleep(UPSTREAM_RETRY), if retry => {}
                }
                let _ops = inner.ops.lock().await;
                if shutdown.is_cancelled() {
                    return;
                }
                let follow = {
                    let st = inner.lock();
                    st.enabled && st.config.use_proxy
                };
                if !follow {
                    retry = false;
                    continue;
                }
                let result = inner.sync_upstream(true).await;
                if !retry && let Err(e) = &result {
                    tracing::warn!(error = %e, "could not update the capture upstream, will retry");
                }
                retry = result.is_err();
            }
        });
    }

    /// Returns the `f50.capture` ubus object.
    pub fn objects(&self) -> Vec<Object> {
        vec![api::object(self)]
    }

    /// Removes `inet f50_capture` and attempts a best-effort `/v1/stop` on shutdown.
    pub async fn shutdown(&self) {
        let _ops = tokio::time::timeout(Duration::from_secs(10), self.inner.ops.lock()).await.ok();
        let (enabled, firewall) = {
            let st = self.inner.lock();
            (st.enabled, st.firewall)
        };
        if firewall {
            self.inner.firewall_down().await;
        }
        if enabled {
            self.inner.stop_engine_best_effort().await;
            self.inner.lock().enabled = false;
        }
    }

    pub(crate) async fn status(&self) -> Value {
        let engine = self.inner.engine.get("/v1/health", STATUS_TIMEOUT).await.ok();
        let (cfg, enabled, last_error) = {
            let st = self.inner.lock();
            (st.config.clone(), st.enabled, st.error.clone())
        };

        let running = engine.as_ref().and_then(|v| v["running"].as_bool()).unwrap_or(false);
        let upstream = engine.as_ref().and_then(|v| v["upstream_proxy"].as_str()).filter(|s| !s.is_empty());
        let proxy_chained = running && upstream.is_some() && upstream == self.inner.current_local_proxy().as_deref();
        let flow_count = engine
            .as_ref()
            .and_then(|v| v["buffered_flows"].as_u64().or_else(|| v["flow_count"].as_u64()))
            .unwrap_or(0);
        let total_captured = engine.as_ref().and_then(|v| v["total_captured"].as_u64()).unwrap_or(0);
        let ca_ready = engine.as_ref().and_then(|v| v["ca_ready"].as_bool()).unwrap_or(false);
        let ca_fingerprint = engine.as_ref().and_then(|v| v["ca_fingerprint"].as_str()).unwrap_or("");
        let engine_version =
            engine.as_ref().and_then(|v| v["version"].as_str().or_else(|| v["engine_version"].as_str())).unwrap_or("");
        let error = last_error
            .or_else(|| engine.as_ref().and_then(|v| v["error"].as_str()).filter(|s| !s.is_empty()).map(str::to_owned));

        json!({
            "enabled": enabled,
            "running": running,
            "mode": cfg.mode,
            "transparent_port": cfg.transparent_port,
            "explicit_port": cfg.explicit_port,
            "mitm_https": cfg.mitm_https,
            "block_quic": cfg.block_quic,
            "use_proxy": cfg.use_proxy,
            "proxy_chained": proxy_chained,
            "target_macs": cfg.target_macs,
            "ports": cfg.ports,
            "host_filter": cfg.host_filter,
            "max_flows": cfg.max_flows,
            "flow_count": flow_count,
            "total_captured": total_captured,
            "ca_ready": ca_ready,
            "ca_fingerprint": ca_fingerprint,
            "engine_version": engine_version,
            "error": error,
        })
    }

    pub(crate) async fn config_set(&self, patch: ConfigPatch) -> Result<Value> {
        let ops = self.inner.ops.lock().await;
        let (mut next, was_enabled) = {
            let st = self.inner.lock();
            (st.config.clone(), st.enabled)
        };
        patch.apply(&mut next)?;
        let path = self.inner.config_path.clone();
        let to_save = next.clone();
        tokio::task::spawn_blocking(move || config::save(&path, &to_save))
            .await
            .map_err(|e| Error::failed(e.to_string()))??;
        let upstream_only = {
            let mut st = self.inner.lock();
            let mut old = std::mem::replace(&mut st.config, next.clone());
            let changed = old.use_proxy != next.use_proxy;
            old.use_proxy = next.use_proxy;
            changed && old == next && st.error.is_none()
        };

        if was_enabled && upstream_only {
            if let Err(e) = self.inner.sync_upstream(next.use_proxy).await {
                self.inner.lock().error = Some(e.message().to_owned());
                return Err(e);
            }
        } else if was_enabled {
            let payload = self.inner.start_payload(&next);
            if let Err(e) = self.inner.engine.post("/v1/start", &payload, START_TIMEOUT).await {
                self.inner.lock().error = Some(e.message().to_owned());
                drop(ops);
                return Err(e);
            }
            if let Err(e) = self.inner.apply_firewall(&next).await {
                self.inner.lock().error = Some(e.message().to_owned());
                drop(ops);
                return Err(e);
            }
            self.inner.lock().error = None;
        }
        drop(ops);
        Ok(self.status().await)
    }

    pub(crate) async fn start_capture(&self) -> Result<Value> {
        let ops = self.inner.ops.lock().await;
        let cfg = self.inner.lock().config.clone();

        if let Err(e) = self.inner.ensure_engine_running().await {
            self.inner.lock().error = Some(e.message().to_owned());
            drop(ops);
            return Err(e);
        }

        let payload = self.inner.start_payload(&cfg);
        if let Err(e) = self.inner.engine.post("/v1/start", &payload, START_TIMEOUT).await {
            self.inner.firewall_down().await;
            let mut st = self.inner.lock();
            st.enabled = false;
            st.error = Some(e.message().to_owned());
            drop(ops);
            return Err(e);
        }

        if let Err(e) = self.inner.apply_firewall(&cfg).await {
            self.inner.stop_engine_best_effort().await;
            let mut st = self.inner.lock();
            st.enabled = false;
            st.error = Some(e.message().to_owned());
            drop(ops);
            return Err(e);
        }

        {
            let mut st = self.inner.lock();
            st.enabled = true;
            st.error = None;
        }
        drop(ops);
        Ok(self.status().await)
    }

    pub(crate) async fn stop_capture(&self) -> Result<Value> {
        let ops = self.inner.ops.lock().await;
        self.inner.firewall_down().await;
        self.inner.stop_engine_best_effort().await;
        {
            let mut st = self.inner.lock();
            st.enabled = false;
            st.error = None;
        }
        drop(ops);
        Ok(self.status().await)
    }

    pub(crate) async fn flows(&self, since: Option<u64>, limit: Option<u32>, wait_ms: Option<u64>) -> Result<Value> {
        let since = since.unwrap_or(0);
        let limit = limit.unwrap_or(100);
        let wait_ms = wait_ms.unwrap_or(0);
        let path = format!("/v1/flows?since={since}&limit={limit}&wait_ms={wait_ms}");
        let timeout = Duration::from_millis(wait_ms).saturating_add(Duration::from_secs(5));
        self.inner.engine.get(&path, timeout).await
    }

    pub(crate) async fn flow_get(&self, id: i64) -> Result<Value> {
        self.inner.engine.get(&format!("/v1/flows/{id}"), SHORT).await
    }

    pub(crate) async fn flows_clear(&self) -> Result<Value> {
        self.inner.engine.post("/v1/flows/clear", &json!({}), SHORT).await
    }

    pub(crate) async fn flow_replay(&self, id: i64) -> Result<Value> {
        {
            // A flow may be replayed after capture stopped and the proxy changed.
            let _ops = self.inner.ops.lock().await;
            let use_proxy = self.inner.lock().config.use_proxy;
            self.inner.sync_upstream(use_proxy).await?;
        }
        self.inner.engine.post(&format!("/v1/flows/{id}/replay"), &json!({}), REPLAY_TIMEOUT).await
    }

    pub(crate) async fn ca_get(&self) -> Result<Value> {
        self.inner.engine.get("/v1/ca", SHORT).await
    }

    pub(crate) async fn ca_regenerate(&self) -> Result<Value> {
        self.inner.engine.post("/v1/ca/regenerate", &json!({}), SHORT).await
    }
}
