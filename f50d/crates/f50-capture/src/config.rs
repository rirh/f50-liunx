//! Persistent capture configuration stored at `<state>/capture/config.json`.

use std::path::Path;

use f50_core::{Error, Result, fsx};
use serde::{Deserialize, Serialize};

use crate::firewall::mac_ok;

pub const MODES: &[&str] = &["transparent", "explicit", "both"];
pub const DEFAULT_TRANSPARENT_PORT: u16 = 17894;
pub const DEFAULT_EXPLICIT_PORT: u16 = 8888;
pub const DEFAULT_MAX_FLOWS: u32 = 1000;
pub const DEFAULT_MAX_BODY_BYTES: u32 = 1_048_576;

/// Persistent configuration for `f50.capture`, stored in `<state>/capture/config.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct CaptureConfig {
    /// `"transparent" | "explicit" | "both"`.
    pub mode: String,
    pub transparent_port: u16,
    pub explicit_port: u16,
    pub mitm_https: bool,
    pub block_quic: bool,
    /// When `f50-proxy` is running and exposes a local proxy URL, chain through it.
    pub use_proxy: bool,
    /// Lower-case `aa:bb:cc:dd:ee:ff`; empty in transparent mode selects all LAN devices.
    pub target_macs: Vec<String>,
    pub ports: Vec<u16>,
    pub host_filter: String,
    pub max_flows: u32,
    pub max_body_bytes: u32,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        CaptureConfig {
            mode: "transparent".to_owned(),
            transparent_port: DEFAULT_TRANSPARENT_PORT,
            explicit_port: DEFAULT_EXPLICIT_PORT,
            mitm_https: true,
            block_quic: true,
            use_proxy: true,
            target_macs: Vec::new(),
            ports: vec![80, 443],
            host_filter: String::new(),
            max_flows: DEFAULT_MAX_FLOWS,
            max_body_bytes: DEFAULT_MAX_BODY_BYTES,
        }
    }
}

impl CaptureConfig {
    /// Whether transparent redirection is active for this mode.
    pub fn wants_transparent(&self) -> bool {
        matches!(self.mode.as_str(), "transparent" | "both")
    }

    /// Normalizes fields loaded from disk so invalid values cannot break startup.
    pub(crate) fn sanitize(&mut self) {
        if !MODES.contains(&self.mode.as_str()) {
            self.mode = "transparent".to_owned();
        }
        if self.transparent_port < 1024 {
            self.transparent_port = DEFAULT_TRANSPARENT_PORT;
        }
        if self.explicit_port < 1024 {
            self.explicit_port = DEFAULT_EXPLICIT_PORT;
        }
        let mut macs = Vec::new();
        for m in &self.target_macs {
            let norm = m.trim().to_ascii_lowercase().replace('-', ":");
            if mac_ok(&norm) && !macs.contains(&norm) {
                macs.push(norm);
            }
        }
        self.target_macs = macs;

        let mut ports = Vec::new();
        for &p in &self.ports {
            if p > 0 && !ports.contains(&p) {
                ports.push(p);
            }
        }
        if ports.is_empty() {
            ports = vec![80, 443];
        }
        self.ports = ports;

        self.host_filter = self.host_filter.trim().to_owned();
        self.max_flows = self.max_flows.clamp(10, 10_000);
        if self.max_body_bytes == 0 {
            self.max_body_bytes = DEFAULT_MAX_BODY_BYTES;
        }
    }
}

/// Partial update applied by `f50.capture config_set`.
#[derive(Debug, Default, Clone)]
pub(crate) struct ConfigPatch {
    pub mode: Option<String>,
    pub explicit_port: Option<u16>,
    pub mitm_https: Option<bool>,
    pub block_quic: Option<bool>,
    pub use_proxy: Option<bool>,
    pub target_macs: Option<Vec<String>>,
    pub ports: Option<Vec<u16>>,
    pub host_filter: Option<String>,
    pub max_flows: Option<u32>,
}

impl ConfigPatch {
    pub(crate) fn apply(self, cfg: &mut CaptureConfig) -> Result<()> {
        if let Some(mode) = self.mode {
            if !MODES.contains(&mode.as_str()) {
                return Err(Error::bad_value("mode"));
            }
            cfg.mode = mode;
        }
        if let Some(port) = self.explicit_port {
            if port < 1024 {
                return Err(Error::bad_value("explicit_port"));
            }
            cfg.explicit_port = port;
        }
        if let Some(v) = self.mitm_https {
            cfg.mitm_https = v;
        }
        if let Some(v) = self.block_quic {
            cfg.block_quic = v;
        }
        if let Some(v) = self.use_proxy {
            cfg.use_proxy = v;
        }
        if let Some(macs) = self.target_macs {
            cfg.target_macs = macs;
        }
        if let Some(ports) = self.ports {
            cfg.ports = ports;
        }
        if let Some(filter) = self.host_filter {
            cfg.host_filter = filter.trim().to_owned();
        }
        if let Some(max_flows) = self.max_flows {
            cfg.max_flows = max_flows.clamp(10, 10_000);
        }
        Ok(())
    }
}

/// Parses a comma/space/semicolon-separated list of MAC addresses into unique lower-case colon form.
pub(crate) fn parse_macs(s: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for raw in s.split([',', ' ', ';']).map(str::trim).filter(|m| !m.is_empty()) {
        let m = raw.to_ascii_lowercase().replace('-', ":");
        if !mac_ok(&m) {
            return Err(Error::bad_value("target_macs"));
        }
        if !out.contains(&m) {
            out.push(m);
        }
    }
    Ok(out)
}

/// Parses a comma/space-separated list of TCP port numbers (`1..=65535`).
pub(crate) fn parse_ports(s: &str) -> Result<Vec<u16>> {
    let mut out = Vec::new();
    for raw in s.split([',', ' ']).map(str::trim).filter(|p| !p.is_empty()) {
        let port: u16 = raw.parse().map_err(|_| Error::bad_value("ports"))?;
        if port == 0 {
            return Err(Error::bad_value("ports"));
        }
        if !out.contains(&port) {
            out.push(port);
        }
    }
    if out.is_empty() {
        return Err(Error::bad_value("ports"));
    }
    Ok(out)
}

/// Loads `config.json` from `path`, falling back to `fallback` if missing or corrupt.
pub(crate) fn load(path: &Path, fallback: CaptureConfig) -> CaptureConfig {
    let mut cfg = match fsx::read_opt(path) {
        Ok(Some(text)) => match serde_json::from_str::<CaptureConfig>(&text) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(error = %e, "capture config is unreadable; using defaults");
                fallback
            }
        },
        Ok(None) => fallback,
        Err(e) => {
            tracing::warn!(error = %e, "could not read capture config; using defaults");
            fallback
        }
    };
    cfg.sanitize();
    cfg
}

/// Persists `cfg` to `path` atomically with mode `0600`.
pub(crate) fn save(path: &Path, cfg: &CaptureConfig) -> Result<()> {
    let data = serde_json::to_vec_pretty(cfg).map_err(|e| Error::failed(format!("encode capture config: {e}")))?;
    fsx::write_atomic(path, &data, 0o600)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_macs_and_ports() {
        assert_eq!(parse_macs("").expect("empty"), Vec::<String>::new());
        assert_eq!(
            parse_macs("AA:BB:CC:DD:EE:FF, 11-22-33-44-55-66, aa:bb:cc:dd:ee:ff").expect("macs"),
            vec!["aa:bb:cc:dd:ee:ff", "11:22:33:44:55:66"]
        );
        assert!(parse_macs("not-a-mac").is_err());

        assert_eq!(parse_ports("80, 443, 8080, 80").expect("ports"), vec![80, 443, 8080]);
        assert!(parse_ports("").is_err());
        assert!(parse_ports("0").is_err());
        assert!(parse_ports("70000").is_err());
    }

    #[test]
    fn load_and_save_roundtrip() {
        let dir = std::env::temp_dir().join(format!("f50-capture-cfg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join("config.json");

        let cfg = CaptureConfig {
            mode: "both".to_owned(),
            target_macs: vec!["aa:bb:cc:dd:ee:ff".to_owned()],
            ports: vec![80, 443, 8443],
            host_filter: "example.com".to_owned(),
            ..Default::default()
        };
        save(&path, &cfg).expect("save");

        let loaded = load(&path, CaptureConfig::default());
        assert_eq!(loaded, cfg);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
