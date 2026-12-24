//! Best-effort kernel network tuning for the F50 proxy data path.
//!
//! Raises socket/TCP buffer ceilings, enables BBR + fq when the kernel advertises `bbr`, and steers receive queues
//! (RPS) across all online CPUs on the primary network interfaces. Every knob is best-effort: missing sysctls or
//! sysfs entries are silently skipped so older or stripped vendor kernels never fail startup.

use std::io::Write;

use f50_platform::Platform;

const SYSCTLS: &[(&str, &str)] = &[
    ("net.core.rmem_max", "8388608"),
    ("net.core.wmem_max", "8388608"),
    ("net.core.rmem_default", "524288"),
    ("net.core.wmem_default", "524288"),
    ("net.ipv4.tcp_rmem", "4096 131072 8388608"),
    ("net.ipv4.tcp_wmem", "4096 131072 8388608"),
    ("net.core.netdev_max_backlog", "4096"),
    ("net.core.somaxconn", "4096"),
    ("net.ipv4.tcp_fastopen", "3"),
    ("net.ipv4.tcp_mtu_probing", "1"),
    ("net.ipv4.tcp_slow_start_after_idle", "0"),
    ("net.netfilter.nf_conntrack_acct", "1"),
];

const RPS_INTERFACES: &[&str] = &["sipa_eth0", "br-lan", "wlan0", "usb0", "rndis0"];

/// Summary of the kernel tuning knobs that succeeded.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct Report {
    pub sysctl_applied: usize,
    pub bbr_enabled: bool,
    pub rps_queues: usize,
}

/// Applies best-effort sysctl, BBR, and RPS tuning through `platform`.
pub(crate) fn apply(platform: &Platform) -> Report {
    let mut report = Report::default();
    let sys = platform.system();

    for &(key, val) in SYSCTLS {
        if sys.sysctl(key, val).is_ok() {
            report.sysctl_applied += 1;
        }
    }

    if sys
        .sysctl_get("net.ipv4.tcp_available_congestion_control")
        .is_some_and(|avail| avail.split_whitespace().any(|cc| cc == "bbr"))
    {
        if sys.sysctl("net.core.default_qdisc", "fq").is_ok() {
            report.sysctl_applied += 1;
        }
        if sys.sysctl("net.ipv4.tcp_congestion_control", "bbr").is_ok() {
            report.sysctl_applied += 1;
            report.bbr_enabled = true;
        }
    }

    let online_path = platform.paths().sys("/sys/devices/system/cpu/online");
    if let Some(mask) = std::fs::read_to_string(&online_path).ok().and_then(|s| parse_cpu_mask(&s)) {
        for dev in RPS_INTERFACES {
            let queues_dir = platform.paths().sys(format!("/sys/class/net/{dev}/queues"));
            let Ok(entries) = std::fs::read_dir(&queues_dir) else {
                continue;
            };
            for entry in entries.flatten() {
                if !entry.file_name().to_str().is_some_and(|n| n.starts_with("rx-")) {
                    continue;
                }
                let rps_path = entry.path().join("rps_cpus");
                let Ok(mut file) = std::fs::OpenOptions::new().write(true).truncate(true).open(&rps_path) else {
                    continue;
                };
                if file.write_all(mask.as_bytes()).is_ok() {
                    report.rps_queues += 1;
                }
            }
        }
    }

    tracing::info!(
        sysctl_applied = report.sysctl_applied,
        bbr_enabled = report.bbr_enabled,
        rps_queues = report.rps_queues,
        "applied kernel network tuning"
    );

    report
}

/// Parses a Linux CPU list (such as `"0-7"` or `"0,2-3"`) into a lowercase hex bitmask capped at 32 CPUs.
/// Returns `None` when the input is invalid or covers fewer than two CPUs.
fn parse_cpu_mask(online: &str) -> Option<String> {
    let trimmed = online.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut mask: u32 = 0;
    for part in trimmed.split(',') {
        let part = part.trim();
        if let Some((a, b)) = part.split_once('-') {
            let start: u32 = a.trim().parse().ok()?;
            let end: u32 = b.trim().parse().ok()?;
            if start > end {
                return None;
            }
            for cpu in start..=end.min(31) {
                mask |= 1u32 << cpu;
            }
        } else {
            let cpu: u32 = part.parse().ok()?;
            if cpu < 32 {
                mask |= 1u32 << cpu;
            }
        }
    }
    (mask.count_ones() > 1).then(|| format!("{mask:x}"))
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use std::path::PathBuf;

    use f50_core::paths::Paths;

    use super::*;

    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("f50-proxy-tuning-{label}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("create temp root");
            TempRoot(dir)
        }

        fn write(&self, rel: &str, content: &str) {
            let path = self.0.join(rel.trim_start_matches('/'));
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).expect("create parent dirs");
            }
            std::fs::write(&path, content).expect("write fixture");
        }

        fn read(&self, rel: &str) -> String {
            std::fs::read_to_string(self.0.join(rel.trim_start_matches('/'))).expect("read fixture")
        }

        fn platform(&self) -> Platform {
            Platform::new(Paths::new(&self.0), None)
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn seed_sysctls(root: &TempRoot) {
        for &(key, _) in SYSCTLS {
            let path = format!("/proc/sys/{}", key.replace('.', "/"));
            root.write(&path, "0\n");
        }
        root.write("/proc/sys/net/core/default_qdisc", "fq_codel\n");
        root.write("/proc/sys/net/ipv4/tcp_congestion_control", "cubic\n");
    }

    #[test]
    fn cpu_range_parsing() {
        assert_eq!(parse_cpu_mask("0-7").as_deref(), Some("ff"));
        assert_eq!(parse_cpu_mask("0-3\n").as_deref(), Some("f"));
        assert_eq!(parse_cpu_mask("0"), None);
        assert_eq!(parse_cpu_mask("0,2-3").as_deref(), Some("d"));
        assert_eq!(parse_cpu_mask("0-63").as_deref(), Some("ffffffff"));
        assert_eq!(parse_cpu_mask(""), None);
        assert_eq!(parse_cpu_mask("3-1"), None);
        assert_eq!(parse_cpu_mask("abc"), None);
    }

    #[test]
    fn sysctls_and_bbr_enabled_when_available() {
        let root = TempRoot::new("bbr-on");
        seed_sysctls(&root);
        root.write("/proc/sys/net/ipv4/tcp_available_congestion_control", "cubic reno bbr\n");

        let report = apply(&root.platform());
        assert_eq!(report, Report { sysctl_applied: SYSCTLS.len() + 2, bbr_enabled: true, rps_queues: 0 });
        for &(key, val) in SYSCTLS {
            let path = format!("/proc/sys/{}", key.replace('.', "/"));
            assert_eq!(root.read(&path), val, "sysctl {key}");
        }
        assert_eq!(root.read("/proc/sys/net/core/default_qdisc"), "fq");
        assert_eq!(root.read("/proc/sys/net/ipv4/tcp_congestion_control"), "bbr");
    }

    #[test]
    fn sysctls_without_bbr_leave_cc_untouched() {
        let root = TempRoot::new("bbr-off");
        seed_sysctls(&root);
        root.write("/proc/sys/net/ipv4/tcp_available_congestion_control", "cubic reno\n");

        let report = apply(&root.platform());
        assert_eq!(report, Report { sysctl_applied: SYSCTLS.len(), bbr_enabled: false, rps_queues: 0 });
        assert_eq!(root.read("/proc/sys/net/core/default_qdisc"), "fq_codel\n");
        assert_eq!(root.read("/proc/sys/net/ipv4/tcp_congestion_control"), "cubic\n");
    }

    #[test]
    fn rps_writes_rx_queues_under_temp_sysroot() {
        let root = TempRoot::new("rps");
        root.write("/sys/devices/system/cpu/online", "0-7\n");
        root.write("/sys/class/net/sipa_eth0/queues/rx-0/rps_cpus", "0\n");
        root.write("/sys/class/net/sipa_eth0/queues/rx-1/rps_cpus", "0\n");
        root.write("/sys/class/net/sipa_eth0/queues/tx-0/rps_cpus", "0\n");
        root.write("/sys/class/net/br-lan/queues/rx-0/rps_cpus", "0\n");
        std::fs::create_dir_all(root.0.join("sys/class/net/wlan0/queues/rx-0")).expect("mkdir rx-0");

        let report = apply(&root.platform());
        assert_eq!(report, Report { sysctl_applied: 0, bbr_enabled: false, rps_queues: 3 });
        assert_eq!(root.read("/sys/class/net/sipa_eth0/queues/rx-0/rps_cpus"), "ff");
        assert_eq!(root.read("/sys/class/net/sipa_eth0/queues/rx-1/rps_cpus"), "ff");
        assert_eq!(root.read("/sys/class/net/sipa_eth0/queues/tx-0/rps_cpus"), "0\n");
        assert_eq!(root.read("/sys/class/net/br-lan/queues/rx-0/rps_cpus"), "ff");
        assert!(!root.0.join("sys/class/net/wlan0/queues/rx-0/rps_cpus").exists());
    }

    #[test]
    fn missing_sysctls_and_sysfs_are_graceful_noop() {
        let root = TempRoot::new("noop");
        let report = apply(&root.platform());
        assert_eq!(report, Report::default());
    }
}
