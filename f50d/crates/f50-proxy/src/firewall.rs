//! The interception (`f50-proxy/DESIGN.md` §2 "Firewall"), only while the proxy runs.
//!
//! - nftables: one table, `inet f50_proxy`, replaced whole and atomically (`delete table` and the definition in one
//!   `nft -f` file under the run directory). `prerouting` sends what LAN clients (and the router's own traffic,
//!   re-routed through `lo` with mark 1) open to the engine's tproxy inbound; `output` marks the router's own traffic
//!   when `intercept_router`, otherwise only dnsmasq's upstream queries. Engine sockets bypass with mark 0xff.
//! - Policy routing: packets with fwmark 1 are delivered locally (`ip rule fwmark 1 lookup 117 pref 1170`, `ip route
//!   local default dev lo table 117`), IPv4 and IPv6. Table 117 and preference 1170 are used by nothing else in f50d
//!   or the image's overlay (checked when this was written).
//! - The LAN interfaces: the LAN bridge netifd reports (`br-lan`), and the USB gadget's netdev when it is not a port
//!   of that bridge (its own bridge, or none).
//!
//! fw4 reloads only its own table (`inet fw4`), so a firewall reload leaves this one alone.

use std::fmt::Write as _;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::rpc::matches;
use f50_core::{Result, fsx};
use f50_platform::{CAPTURE_CT_MARK, Platform};

pub(crate) const TABLE: &str = "f50_proxy";
/// The mark the interception sets; the policy rule delivers it locally.
pub(crate) const FWMARK: u32 = 1;
pub(crate) const ROUTE_TABLE: u32 = 117;
pub(crate) const RULE_PREF: u32 = 1170;

const SHORT: Duration = Duration::from_secs(10);

/// Never intercepted: private, loopback, link-local, multicast, CGNAT and reserved ranges.
/// Gateway mode uses `compatible` DNS (protected real IPv4 answers rather than Fake-IP, because
/// dnsmasq forwards queries from the router's own address while connections arrive from LAN
/// clients), so the entire RFC 2544 benchmark range (`198.18.0.0/15`) stays bypassed. That also
/// keeps stale or client-local Fake-IPs from being sent through the proxy node to time out.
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

/// The gadget netdevs that may carry a USB host's traffic.
const USB_NETDEVS: &[&str] = &["usb0", "rndis0"];

/// What the ruleset is made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Spec {
    pub lan_if: Vec<String>,
    /// Lower-case `aa:bb:cc:dd:ee:ff`.
    pub bypass_macs: Vec<String>,
    pub intercept_router: bool,
    pub tproxy_port: u16,
    /// The engine's own mark.
    pub mark: u32,
    /// Leading unconditional direct IPv4 CIDRs bypassed in kernel nftables.
    pub direct_v4: Vec<String>,
    /// Leading unconditional direct IPv6 CIDRs bypassed in kernel nftables.
    pub direct_v6: Vec<String>,
}

/// An interface name nft may quote: IFNAMSIZ, no quote or blank.
pub(crate) fn ifname_ok(s: &str) -> bool {
    s.len() <= 15 && matches("[A-Za-z0-9][A-Za-z0-9_.:@-]*", s)
}

pub(crate) fn mac_ok(s: &str) -> bool {
    matches("[0-9a-f]{2}(:[0-9a-f]{2}){5}", s)
}

fn parse_cidr(s: &str) -> Option<(bool, String)> {
    let (addr, prefix) = s.trim().split_once('/')?;
    if let Ok(ip) = addr.parse::<Ipv4Addr>() {
        let p: u8 = prefix.parse().ok()?;
        return (p <= 32).then(|| (false, format!("{ip}/{p}")));
    }
    if let Ok(ip) = addr.parse::<Ipv6Addr>() {
        let p: u8 = prefix.parse().ok()?;
        return (p <= 128).then(|| (true, format!("{ip}/{p}")));
    }
    None
}

fn strip_comment(line: &str) -> &str {
    let mut quote: Option<u8> = None;
    for (i, b) in line.bytes().enumerate() {
        match (quote, b) {
            (None, b'"' | b'\'') => quote = Some(b),
            (Some(q), b) if q == b => quote = None,
            (None, b'#') => return &line[..i],
            _ => {}
        }
    }
    line
}

fn unquote(s: &str) -> Option<&str> {
    let s = s.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        let inner = &s[1..s.len() - 1];
        return (!inner.contains('"')).then_some(inner);
    }
    if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
        let inner = &s[1..s.len() - 1];
        return (!inner.contains('\'')).then_some(inner);
    }
    (!s.is_empty()).then_some(s)
}

#[derive(Default)]
struct RuleItem {
    cidrs: Vec<String>,
    outbound: Option<String>,
    other_key: bool,
    in_cidr_list: bool,
}

impl RuleItem {
    fn feed_kv(&mut self, rest: &str) {
        self.in_cidr_list = false;
        let Some((key, val)) = rest.split_once(':') else {
            self.other_key = true;
            return;
        };
        let key = key.trim();
        let val = val.trim();
        match key {
            "ip_cidr" => {
                if val.is_empty() {
                    self.in_cidr_list = true;
                } else if let Some(inner) = val.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
                    for part in inner.split(',') {
                        let part = part.trim();
                        if part.is_empty() {
                            continue;
                        }
                        match unquote(part) {
                            Some(cidr) => self.cidrs.push(cidr.to_owned()),
                            None => self.other_key = true,
                        }
                    }
                } else if val.starts_with('[') || val.starts_with('{') {
                    self.other_key = true;
                } else if let Some(cidr) = unquote(val) {
                    self.cidrs.push(cidr.to_owned());
                } else {
                    self.other_key = true;
                }
            }
            "outbound" => match unquote(val) {
                Some(out) if self.outbound.is_none() => self.outbound = Some(out.to_owned()),
                _ => self.other_key = true,
            },
            _ => self.other_key = true,
        }
    }

    fn flush(self, v4: &mut Vec<String>, v6: &mut Vec<String>) -> bool {
        if self.other_key || self.outbound.as_deref() != Some("direct") || self.cidrs.is_empty() {
            return false;
        }
        for raw in self.cidrs {
            let Some((is_v6, cidr)) = parse_cidr(&raw) else {
                continue;
            };
            let dst = if is_v6 { &mut *v6 } else { &mut *v4 };
            if !dst.contains(&cidr) {
                dst.push(cidr);
            }
        }
        true
    }
}

/// Extracts leading unconditional `ip_cidr` rules whose `outbound` is `direct` from the YAML
/// `rules:` section, stopping at the first non-direct rule or any rule using `action`, `rule_set`,
/// `domain`, `domain_suffix`, or other match keys.
pub(crate) fn extract_early_direct_cidrs(yaml: &str) -> (Vec<String>, Vec<String>) {
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    let mut in_rules = false;
    let mut item_indent: Option<usize> = None;
    let mut current: Option<RuleItem> = None;

    for raw in yaml.lines() {
        let stripped = strip_comment(raw).trim_end();
        let trimmed = stripped.trim_start();
        if trimmed.is_empty() {
            continue;
        }
        let indent = stripped.len() - trimmed.len();
        if !in_rules {
            if indent == 0 && trimmed == "rules:" {
                in_rules = true;
            }
            continue;
        }
        if indent == 0 && !trimmed.starts_with('-') {
            break;
        }
        if let Some(base) = item_indent
            && indent < base
        {
            break;
        }

        let is_item_start =
            item_indent.is_none_or(|base| indent == base) && (trimmed == "-" || trimmed.starts_with("- "));
        if is_item_start {
            if let Some(prev) = current.take()
                && !prev.flush(&mut v4, &mut v6)
            {
                return (v4, v6);
            }
            item_indent.get_or_insert(indent);
            let mut item = RuleItem::default();
            let after = trimmed.strip_prefix('-').unwrap_or("").trim();
            if !after.is_empty() {
                item.feed_kv(after);
            }
            current = Some(item);
            continue;
        }

        let Some(item) = current.as_mut() else {
            break;
        };
        if item.in_cidr_list
            && let Some(after) = trimmed.strip_prefix("- ")
        {
            match unquote(after) {
                Some(cidr) => item.cidrs.push(cidr.to_owned()),
                None => item.other_key = true,
            }
        } else {
            item.feed_kv(trimmed);
        }
    }

    if let Some(last) = current {
        let _ = last.flush(&mut v4, &mut v6);
    }
    (v4, v6)
}

fn list(items: impl IntoIterator<Item = String>) -> String {
    items.into_iter().collect::<Vec<_>>().join(", ")
}

fn write_sets(t: &mut String, s: &Spec) {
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
    let ifs: Vec<String> = s.lan_if.iter().filter(|i| ifname_ok(i)).map(|i| format!("\"{i}\"")).collect();
    let _ = write!(t, "\tset lan_if {{\n\t\ttype ifname\n");
    if !ifs.is_empty() {
        let _ = writeln!(t, "\t\telements = {{ {} }}", list(ifs));
    }
    let _ = writeln!(t, "\t}}");
    let macs: Vec<String> = s.bypass_macs.iter().filter(|m| mac_ok(m)).cloned().collect();
    let _ = write!(t, "\tset bypass_mac {{\n\t\ttype ether_addr\n");
    if !macs.is_empty() {
        let _ = writeln!(t, "\t\telements = {{ {} }}", list(macs));
    }
    let _ = writeln!(t, "\t}}");
}

fn write_capture_rule(t: &mut String, verdict: &str) {
    let _ = writeln!(
        t,
        "\t\tiifname @lan_if meta l4proto tcp ct direction original ct mark & {CAPTURE_CT_MARK:#x} != 0 {verdict}"
    );
}

/// The whole `nft -f` file: the old table removed (made first so the delete never fails) and the new one.
pub(crate) fn ruleset(s: &Spec) -> String {
    let mut t = String::new();
    let port = s.tproxy_port;
    let mark = s.mark;
    write_sets(&mut t, s);

    let direct4: Vec<String> =
        s.direct_v4.iter().filter_map(|c| parse_cidr(c).filter(|(is_v6, _)| !is_v6).map(|(_, c)| c)).collect();
    let direct6: Vec<String> =
        s.direct_v6.iter().filter_map(|c| parse_cidr(c).filter(|(is_v6, _)| *is_v6).map(|(_, c)| c)).collect();
    if !direct4.is_empty() {
        let _ = writeln!(
            t,
            "\tset direct4 {{\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = {{ {} }}\n\t}}",
            direct4.join(", ")
        );
    }
    if !direct6.is_empty() {
        let _ = writeln!(
            t,
            "\tset direct6 {{\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = {{ {} }}\n\t}}",
            direct6.join(", ")
        );
    }

    let dns4 = format!(
        "meta nfproto ipv4 meta l4proto {{ tcp, udp }} th dport 53 fib daddr type != local meta mark set {FWMARK:#x}"
    );
    let dns6 = format!(
        "meta nfproto ipv6 meta l4proto {{ tcp, udp }} th dport 53 fib daddr type != local meta mark set {FWMARK:#x}"
    );
    let mut bypass: Vec<&str> = Vec::with_capacity(5);
    bypass.push("fib daddr type local return");
    bypass.push("ip daddr @bypass4 return");
    if !direct4.is_empty() {
        bypass.push("ip daddr @direct4 return");
    }
    bypass.push("ip6 daddr @bypass6 return");
    if !direct6.is_empty() {
        bypass.push("ip6 daddr @direct6 return");
    }

    let _ = writeln!(t, "\tchain prerouting {{\n\t\ttype filter hook prerouting priority mangle; policy accept;");
    let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
    let _ = writeln!(t, "\t\tiifname != \"lo\" iifname != @lan_if return");
    let _ = writeln!(t, "\t\tiifname \"lo\" meta mark != {FWMARK:#x} return");
    let _ = writeln!(t, "\t\tiifname @lan_if ether saddr @bypass_mac return");
    // Capture selects new connections before mangle. Leave their original direction to REDIRECT,
    // including subsequent packets whose destination has not yet been rewritten by conntrack.
    write_capture_rule(&mut t, "return");
    let _ = writeln!(t, "\t\t{dns4} tproxy ip to 127.0.0.1:{port} accept");
    let _ = writeln!(t, "\t\t{dns6} tproxy ip6 to [::1]:{port} accept");
    for b in &bypass {
        let _ = writeln!(t, "\t\t{b}");
    }
    let _ = writeln!(
        t,
        "\t\tmeta nfproto ipv4 meta l4proto {{ tcp, udp }} meta mark set {FWMARK:#x} tproxy ip to 127.0.0.1:{port} accept"
    );
    let _ = writeln!(
        t,
        "\t\tmeta nfproto ipv6 meta l4proto {{ tcp, udp }} meta mark set {FWMARK:#x} tproxy ip6 to [::1]:{port} accept"
    );
    let _ = writeln!(t, "\t}}");

    // LAN queries to the router stay with dnsmasq for local names and DHCP leases. Its upstream
    // sockets are router-originated even when only LAN traffic is proxied.
    let _ = writeln!(t, "\tchain output {{\n\t\ttype route hook output priority mangle; policy accept;");
    let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
    let _ = writeln!(t, "\t\toifname \"sipa_eth1\" return");
    let source = if s.intercept_router { "" } else { "meta skuid \"dnsmasq\" " };
    let _ = writeln!(t, "\t\t{source}{dns4} return");
    let _ = writeln!(t, "\t\t{source}{dns6} return");
    if s.intercept_router {
        for b in &bypass {
            let _ = writeln!(t, "\t\t{b}");
        }
        let _ = writeln!(t, "\t\tmeta l4proto {{ tcp, udp }} meta mark set {FWMARK:#x}");
    }
    let _ = writeln!(t, "\t}}");
    let _ = writeln!(t, "}}");
    t
}

/// Kill-switch `nft -f` file: drops forwarded LAN and (when `intercept_router`) router internet traffic
/// while preserving local UI/LAN management, bypassed MACs, and the engine's own `mark`ed probes.
pub(crate) fn block_ruleset(s: &Spec) -> String {
    let mut t = String::new();
    let mark = s.mark;
    write_sets(&mut t, s);

    let bypass = ["fib daddr type local return", "ip daddr @bypass4 return", "ip6 daddr @bypass6 return"];

    // REDIRECT delivers captured WAN requests locally, so they never reach the forward kill-switch.
    let _ = writeln!(t, "\tchain prerouting {{\n\t\ttype filter hook prerouting priority mangle; policy accept;");
    let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
    let _ = writeln!(t, "\t\tiifname @lan_if ether saddr @bypass_mac return");
    write_capture_rule(&mut t, "drop");
    let _ = writeln!(t, "\t}}");

    let _ = writeln!(t, "\tchain forward {{\n\t\ttype filter hook forward priority filter; policy accept;");
    let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
    let _ = writeln!(t, "\t\tiifname != @lan_if return");
    let _ = writeln!(t, "\t\tether saddr @bypass_mac return");
    for b in bypass {
        let _ = writeln!(t, "\t\t{b}");
    }
    let _ = writeln!(t, "\t\tdrop");
    let _ = writeln!(t, "\t}}");

    if s.intercept_router {
        let _ = writeln!(t, "\tchain output {{\n\t\ttype filter hook output priority filter; policy accept;");
        let _ = writeln!(t, "\t\tmeta mark {mark:#x} return");
        let _ = writeln!(t, "\t\toifname \"sipa_eth1\" return");
        for b in bypass {
            let _ = writeln!(t, "\t\t{b}");
        }
        let _ = writeln!(t, "\t\tdrop");
        let _ = writeln!(t, "\t}}");
    }
    let _ = writeln!(t, "}}");
    t
}

/// Only the removal (the table made first, so it never fails for a table that is not there).
pub(crate) fn removal() -> String {
    format!("table inet {TABLE}\ndelete table inet {TABLE}\n")
}

/// The LAN interfaces: netifd's device of `lan` (else `default_bridge`), and each gadget netdev that is not one of
/// its ports (the bridge it is in instead, or itself).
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

async fn ip(args: &[&str]) -> Result<()> {
    Cmd::new("ip").args(args).timeout(SHORT).ok().await.map(drop)
}

async fn ip_quiet(args: &[&str]) -> bool {
    Cmd::new("ip").args(args).timeout(SHORT).output().await.is_ok_and(|o| o.success())
}

/// The policy rule and the local route, both families. A rule left by an earlier run is replaced, not doubled.
pub(crate) async fn routes_up() -> Result<()> {
    let (mark, table, pref) = (FWMARK.to_string(), ROUTE_TABLE.to_string(), RULE_PREF.to_string());
    for fam in ["-4", "-6"] {
        for _ in 0..4 {
            if !ip_quiet(&[fam, "rule", "del", "pref", &pref]).await {
                break;
            }
        }
        ip(&[fam, "rule", "add", "fwmark", &mark, "lookup", &table, "pref", &pref]).await?;
        ip(&[fam, "route", "replace", "local", "default", "dev", "lo", "table", &table]).await?;
    }
    Ok(())
}

pub(crate) async fn routes_down() {
    let (table, pref) = (ROUTE_TABLE.to_string(), RULE_PREF.to_string());
    for fam in ["-4", "-6"] {
        for _ in 0..4 {
            if !ip_quiet(&[fam, "rule", "del", "pref", &pref]).await {
                break;
            }
        }
        ip_quiet(&[fam, "route", "flush", "table", &table]).await;
    }
}

/// `nft -f` of `text`, written to `file` first (kept for whoever looks at what was applied).
pub(crate) async fn nft(file: &Path, text: &str) -> Result<()> {
    fsx::write_atomic(file, text.as_bytes(), 0o600)?;
    Cmd::new("nft").arg("-f").arg(file).timeout(SHORT).ok().await.map(drop).map_err(|e| e.context("nft"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Spec {
        Spec {
            lan_if: vec!["br-lan".into(), "usb0".into(), "bad\"name".into()],
            bypass_macs: vec!["aa:bb:cc:dd:ee:ff".into(), "nope".into()],
            intercept_router: true,
            tproxy_port: 17892,
            mark: 255,
            direct_v4: vec![],
            direct_v6: vec![],
        }
    }

    #[test]
    fn ruleset_with_router_and_macs() {
        let t = ruleset(&spec());
        assert!(t.starts_with("table inet f50_proxy\ndelete table inet f50_proxy\ntable inet f50_proxy {\n"));
        assert!(t.contains("elements = { \"br-lan\", \"usb0\" }"), "{t}");
        assert!(!t.contains("bad"));
        assert!(t.contains("type ether_addr\n\t\telements = { aa:bb:cc:dd:ee:ff }\n"));
        assert!(t.contains("100.64.0.0/10"));
        assert!(t.contains("fe80::/10"));
        assert!(t.contains("meta mark 0xff return"));
        assert!(t.contains("iifname != \"lo\" iifname != @lan_if return"));
        assert!(t.contains("iifname \"lo\" meta mark != 0x1 return"));
        assert!(t.contains("iifname @lan_if ether saddr @bypass_mac return"));
        assert!(t.contains("tproxy ip to 127.0.0.1:17892 accept"));
        assert!(t.contains("tproxy ip6 to [::1]:17892 accept"));
        // the DNS rule comes before the bypass sets, so carrier DNS on 10.x is still split
        let dns = t.find("th dport 53").expect("dns");
        let bypass = t.find("ip daddr @bypass4 return").expect("bypass");
        assert!(dns < bypass);
        assert!(t.contains("chain output {\n\t\ttype route hook output priority mangle; policy accept;"));
        assert!(t.contains("\t\tmeta l4proto { tcp, udp } meta mark set 0x1\n"));
        assert_eq!(t.matches('{').count(), t.matches('}').count());
        assert!(t.ends_with("}\n"));
    }

    #[test]
    fn ruleset_without_router_or_macs() {
        let t = ruleset(&Spec { intercept_router: false, bypass_macs: vec![], ..spec() });
        let output = t.split_once("chain output").expect("dnsmasq output").1;
        assert_eq!(output.matches("meta skuid \"dnsmasq\"").count(), 2);
        assert!(!output.contains("meta l4proto { tcp, udp } meta mark set"));
        assert!(t.contains("set bypass_mac {\n\t\ttype ether_addr\n\t}"), "an empty set has no elements: {t}");
        assert!(t.contains("198.18.0.0/15"), "gateway uses compatible DNS, so RFC 2544 stays bypassed: {t}");
        assert!(t.contains("chain prerouting"));
        assert_eq!(t.matches('{').count(), t.matches('}').count());
        assert_eq!(removal(), "table inet f50_proxy\ndelete table inet f50_proxy\n");
    }

    #[test]
    fn block_ruleset_with_and_without_router() {
        let t = block_ruleset(&spec());
        assert!(t.starts_with("table inet f50_proxy\ndelete table inet f50_proxy\ntable inet f50_proxy {\n"));
        assert!(t.contains("chain forward {\n\t\ttype filter hook forward priority filter; policy accept;"));
        assert!(t.contains("iifname != @lan_if return"));
        assert!(t.contains("ether saddr @bypass_mac return"));
        assert!(t.contains("chain output {\n\t\ttype filter hook output priority filter; policy accept;"));
        assert!(t.contains("meta mark 0xff return"));
        assert!(t.contains("\t\tdrop\n"));
        assert_eq!(t.matches('{').count(), t.matches('}').count());

        let no_router = block_ruleset(&Spec { intercept_router: false, ..spec() });
        assert!(no_router.contains("chain forward"));
        assert!(!no_router.contains("chain output"));
        assert_eq!(no_router.matches('{').count(), no_router.matches('}').count());
    }

    #[test]
    fn names_and_macs() {
        assert!(ifname_ok("br-lan") && ifname_ok("usb0") && ifname_ok("wlan0.1"));
        assert!(!ifname_ok("") && !ifname_ok("a b") && !ifname_ok("x\"") && !ifname_ok("abcdefghijklmnop"));
        assert!(mac_ok("aa:bb:cc:00:11:22") && !mac_ok("AA:BB:CC:00:11:22") && !mac_ok("aa:bb:cc:00:11"));
    }

    #[test]
    fn extract_early_direct_cidrs_default_yaml() {
        let (v4, v6) = extract_early_direct_cidrs(include_str!("default.yaml"));
        assert_eq!(v4, vec!["17.0.0.0/8"]);
        assert_eq!(v6, vec!["2620:149::/32", "2403:300::/32", "2a01:b740::/32"]);
    }

    #[test]
    fn extract_early_direct_cidrs_stops_at_barriers_and_validates() {
        let yaml = r#"
rules:
  - ip_cidr: ["17.0.0.0/8", "1.2.3.0/24", "invalid/99", "not-a-cidr"]
    outbound: direct
  - ip_cidr:
      - 2620:149::/32
      - '17.0.0.0/8'
    outbound: "direct" # trailing comment
  - action: resolve
  - ip_cidr: ["8.8.8.0/24"]
    outbound: direct
"#;
        let (v4, v6) = extract_early_direct_cidrs(yaml);
        assert_eq!(v4, vec!["17.0.0.0/8", "1.2.3.0/24"]);
        assert_eq!(v6, vec!["2620:149::/32"]);

        let non_direct_first = r#"
rules:
  - ip_cidr: ["17.0.0.0/8"]
    outbound: proxy
  - ip_cidr: ["1.2.3.0/24"]
    outbound: direct
"#;
        assert_eq!(extract_early_direct_cidrs(non_direct_first), (vec![], vec![]));

        let rule_set_barrier = r#"
rules:
  - ip_cidr: ["17.0.0.0/8"]
    outbound: direct
  - rule_set: ["geoip-cn"]
    outbound: direct
  - ip_cidr: ["1.2.3.0/24"]
    outbound: direct
"#;
        assert_eq!(extract_early_direct_cidrs(rule_set_barrier), (vec!["17.0.0.0/8".into()], vec![]));

        let conditional_rule = r#"
rules:
  - ip_cidr: ["17.0.0.0/8"]
    port: 443
    outbound: direct
  - ip_cidr: ["1.2.3.0/24"]
    outbound: direct
"#;
        assert_eq!(extract_early_direct_cidrs(conditional_rule), (vec![], vec![]));
    }

    #[test]
    fn ruleset_with_direct_cidrs() {
        let s = Spec {
            direct_v4: vec!["17.0.0.0/8".into(), "bad/33".into()],
            direct_v6: vec!["2A01:B740::/32".into(), "nope".into()],
            ..spec()
        };
        let t = ruleset(&s);
        assert!(
            t.contains(
                "\tset direct4 {\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { 17.0.0.0/8 }\n\t}\n"
            ),
            "{t}"
        );
        assert!(
            t.contains(
                "\tset direct6 {\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { 2a01:b740::/32 }\n\t}\n"
            ),
            "{t}"
        );
        assert!(!t.contains("bad/33") && !t.contains("nope"));
        assert!(t.contains("\t\tip daddr @bypass4 return\n\t\tip daddr @direct4 return\n"));
        assert!(t.contains("\t\tip6 daddr @bypass6 return\n\t\tip6 daddr @direct6 return\n"));
        // Both prerouting and output (intercept_router=true) include the direct returns.
        assert_eq!(t.matches("ip daddr @direct4 return").count(), 2);
        assert_eq!(t.matches("ip6 daddr @direct6 return").count(), 2);
        assert_eq!(t.matches('{').count(), t.matches('}').count());

        // When empty, direct4/direct6 sets and rules are omitted.
        let empty = ruleset(&spec());
        assert!(!empty.contains("direct4") && !empty.contains("direct6"));
    }
}
