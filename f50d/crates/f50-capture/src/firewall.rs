//! Atomic nftables redirection (`table inet f50_capture`) for transparent capture.
//!
//! On the F50's 5.4 kernel, nat chain priorities only order lookups inside the dstnat hook (-100).
//! A filter hook at -160 selects connections before f50_proxy's TPROXY (-150) can assign a socket.
//! Conntrack keeps that decision for the lifetime of the REDIRECT mapping, across ruleset changes.

use std::fmt::Write as _;
use std::path::Path;
use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::rpc::matches;
use f50_core::{Result, fsx};
use f50_platform::{CAPTURE_CT_MARK, Platform};

pub(crate) const TABLE: &str = "f50_capture";
pub(crate) const PROXY_MARK: u32 = 0xff;
const SHORT: Duration = Duration::from_secs(10);

const BYPASS4: &[&str] = &[
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.0.2.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
    "224.0.0.0/4",
    "240.0.0.0/4",
];

const BYPASS6: &[&str] =
    &["::/127", "::ffff:0:0/96", "64:ff9b::/96", "100::/64", "2001:db8::/32", "fc00::/7", "fe80::/10", "ff00::/8"];

const USB_NETDEVS: &[&str] = &["usb0", "rndis0"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Spec {
    pub lan_if: Vec<String>,
    /// Lower-case `aa:bb:cc:dd:ee:ff`.
    pub target_macs: Vec<String>,
    pub ports: Vec<u16>,
    pub transparent_port: u16,
    pub block_quic: bool,
    pub mark: u32,
}

pub(crate) fn ifname_ok(s: &str) -> bool {
    s.len() <= 15 && matches("[A-Za-z0-9][A-Za-z0-9_.:@-]*", s)
}

pub(crate) fn mac_ok(s: &str) -> bool {
    matches("[0-9a-f]{2}(:[0-9a-f]{2}){5}", s)
}

fn list(items: impl IntoIterator<Item = String>) -> String {
    items.into_iter().collect::<Vec<_>>().join(", ")
}

/// Idempotent table deletion (creates the table first so `delete table` never fails).
pub(crate) fn removal() -> String {
    format!("table inet {TABLE}\ndelete table inet {TABLE}\n")
}

/// Builds the atomic `nft -f` ruleset for `table inet f50_capture`.
///
/// If `target_macs` is empty, redirects all LAN devices on `lan_if`. If `lan_if` or `ports` is empty,
/// returns [`removal()`] so nothing is redirected.
pub(crate) fn ruleset(s: &Spec) -> String {
    let ifs: Vec<String> = s.lan_if.iter().filter(|i| ifname_ok(i)).map(|i| format!("\"{i}\"")).collect();
    let macs: Vec<String> = s.target_macs.iter().filter(|m| mac_ok(m)).cloned().collect();
    let ports: Vec<String> = s.ports.iter().copied().filter(|&p| p > 0).map(|p| p.to_string()).collect();

    if ifs.is_empty() || ports.is_empty() || (!s.target_macs.is_empty() && macs.is_empty()) {
        return removal();
    }

    let mut t = String::new();
    let mark = s.mark;
    let port = s.transparent_port;
    let mac_filter = if macs.is_empty() { "" } else { " ether saddr @target_mac" };

    let _ = writeln!(t, "table inet {TABLE}\ndelete table inet {TABLE}\ntable inet {TABLE} {{");
    let _ = writeln!(
        t,
        "\tset bypass4 {{\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\telements = {{ {} }}\n\t}}",
        BYPASS4.join(", ")
    );
    let _ = writeln!(
        t,
        "\tset bypass6 {{\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\telements = {{ {} }}\n\t}}",
        BYPASS6.join(", ")
    );
    let _ = writeln!(t, "\tset lan_if {{\n\t\ttype ifname\n\t\telements = {{ {} }}\n\t}}", list(ifs));
    if !macs.is_empty() {
        let _ = writeln!(t, "\tset target_mac {{\n\t\ttype ether_addr\n\t\telements = {{ {} }}\n\t}}", list(macs));
    }
    let _ = writeln!(t, "\tset capture_ports {{\n\t\ttype inet_service\n\t\telements = {{ {} }}\n\t}}", list(ports));

    // A retransmitted SYN can still be 'new' after confirmation. Never take an existing proxy
    // connection away from TPROXY: NAT can only establish a mapping on the first packet.
    let _ = writeln!(t, "\tchain capture_tcp {{\n\t\ttype filter hook prerouting priority -160; policy accept;");
    let _ = writeln!(t, "\t\tiifname != @lan_if return");
    let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
    let _ = writeln!(t, "\t\tct status confirmed return");
    let _ = writeln!(t, "\t\tfib daddr type local return");
    let _ = writeln!(t, "\t\tip daddr @bypass4 return");
    let _ = writeln!(t, "\t\tip6 daddr @bypass6 return");
    let _ =
        writeln!(t, "\t\tct state new{mac_filter} tcp dport @capture_ports ct mark set ct mark | {CAPTURE_CT_MARK:#x}");
    let _ = writeln!(t, "\t}}");

    let _ = writeln!(t, "\tchain prerouting_nat {{\n\t\ttype nat hook prerouting priority -160; policy accept;");
    let _ = writeln!(t, "\t\tct mark & {CAPTURE_CT_MARK:#x} == 0 return");
    let _ = writeln!(t, "\t\tiifname @lan_if{mac_filter} tcp dport @capture_ports redirect to :{port}");
    let _ = writeln!(t, "\t}}");

    if s.block_quic {
        let _ =
            writeln!(t, "\tchain prerouting_filter {{\n\t\ttype filter hook prerouting priority -160; policy accept;");
        let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
        let _ = writeln!(t, "\t\tfib daddr type local return");
        let _ = writeln!(t, "\t\tip daddr @bypass4 return");
        let _ = writeln!(t, "\t\tip6 daddr @bypass6 return");
        let _ = writeln!(t, "\t\tiifname @lan_if{mac_filter} udp dport 443 drop");
        let _ = writeln!(t, "\t}}");
    }

    let _ = writeln!(t, "}}");
    t
}

/// Discovers LAN interfaces: netifd's device for `lan` (or `default_bridge`) plus any unbridged USB gadget netdevs.
pub(crate) async fn lan_interfaces(platform: &Platform, lan: &str, default_bridge: &str) -> Vec<String> {
    let bridge = platform.netifd().interface_device(lan).await.ok().flatten().filter(|d| ifname_ok(d));
    let bridge = bridge.unwrap_or_else(|| default_bridge.to_owned());
    let mut out = vec![bridge.clone()];
    let net = platform.paths().sys("/sys/class/net");
    for dev in USB_NETDEVS {
        let d = net.join(dev);
        if !d.exists() {
            continue;
        }
        let master = std::fs::read_link(d.join("master"))
            .ok()
            .and_then(|l| l.file_name().map(|n| n.to_string_lossy().into_owned()));
        let iface = match master {
            Some(m) if m == bridge => continue,
            Some(m) => m,
            None => (*dev).to_owned(),
        };
        if ifname_ok(&iface) && !out.contains(&iface) {
            out.push(iface);
        }
    }
    out
}

/// Applies `text` atomically via `nft -f` after writing it to `file`.
pub(crate) async fn nft(file: &Path, text: &str) -> Result<()> {
    fsx::write_atomic(file, text.as_bytes(), 0o600)?;
    Cmd::new("nft").arg("-f").arg(file).timeout(SHORT).ok().await.map(drop).map_err(|e| e.context("nft"))
}

/// Cleanly and idempotently removes `table inet f50_capture`.
pub(crate) async fn remove(file: &Path) -> Result<()> {
    nft(file, &removal()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Spec {
        Spec {
            lan_if: vec!["br-lan".into(), "usb0".into(), "bad\"if".into()],
            target_macs: vec!["aa:bb:cc:dd:ee:ff".into(), "INVALID".into()],
            ports: vec![80, 443],
            transparent_port: 17894,
            block_quic: true,
            mark: PROXY_MARK,
        }
    }

    #[test]
    fn ruleset_with_targets_and_quic_block() {
        let t = ruleset(&spec());
        assert!(t.starts_with("table inet f50_capture\ndelete table inet f50_capture\ntable inet f50_capture {\n"));
        assert!(t.contains("set lan_if {\n\t\ttype ifname\n\t\telements = { \"br-lan\", \"usb0\" }\n\t}"), "{t}");
        assert!(!t.contains("bad\"if"));
        assert!(t.contains("set target_mac {\n\t\ttype ether_addr\n\t\telements = { aa:bb:cc:dd:ee:ff }\n\t}"), "{t}");
        assert!(!t.contains("INVALID"));
        assert!(t.contains("set capture_ports {\n\t\ttype inet_service\n\t\telements = { 80, 443 }\n\t}"), "{t}");
        assert!(t.contains("chain prerouting_nat {\n\t\ttype nat hook prerouting priority -160; policy accept;"));
        assert!(t.contains("\t\tmeta mark 0xff return\n"));
        assert!(t.contains("\t\tfib daddr type local return\n"));
        assert!(t.contains("\t\tip daddr @bypass4 return\n"));
        assert!(t.contains("\t\tip6 daddr @bypass6 return\n"));
        assert!(
            t.contains("\t\tiifname @lan_if ether saddr @target_mac tcp dport @capture_ports redirect to :17894\n")
        );
        assert!(t.contains("chain prerouting_filter {\n\t\ttype filter hook prerouting priority -160; policy accept;"));
        assert!(t.contains("\t\tiifname @lan_if ether saddr @target_mac udp dport 443 drop\n"));
        assert_eq!(t.matches('{').count(), t.matches('}').count());
        assert!(t.ends_with("}\n"));
    }

    #[test]
    fn ruleset_without_quic_block() {
        let t = ruleset(&Spec { block_quic: false, ..spec() });
        assert!(t.contains("chain prerouting_nat"));
        assert!(!t.contains("chain prerouting_filter"));
        assert!(!t.contains("udp dport 443"));
        assert_eq!(t.matches('{').count(), t.matches('}').count());
    }

    #[test]
    fn ruleset_with_empty_target_macs_captures_all_lan_devices() {
        let t = ruleset(&Spec { target_macs: vec![], ..spec() });
        assert!(!t.contains("set target_mac"));
        assert!(t.contains("\t\tiifname @lan_if tcp dport @capture_ports redirect to :17894\n"), "{t}");
        assert!(t.contains("\t\tiifname @lan_if udp dport 443 drop\n"), "{t}");
        assert_eq!(t.matches('{').count(), t.matches('}').count());

        let invalid_only = ruleset(&Spec { target_macs: vec!["not-a-mac".into()], ..spec() });
        assert_eq!(invalid_only, removal());
    }
}
