//! The boot stages other than the vendor one (`vendor.rs`): early (the recorder), hardware, post.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::time::Duration;

use f50_core::exec::Cmd;
use f50_core::{Error, Result};
use f50_platform::netifd::{addresses, device_of, is_up};
use serde_json::Value;

use crate::modules::{guard, order};
use crate::recorder::Recorder;
use crate::report::Steps;
use crate::{Hw, board, slot, wcn};

impl Hw {
    pub(crate) fn guard(&self) -> Option<guard::Guard> {
        let moddir = self.platform().modules().module_dir()?;
        let krel = moddir.file_name()?.to_string_lossy().into_owned();
        Some(guard::Guard { cache: self.platform().paths().run().join("modprobe-guard"), moddir, krel })
    }
}

/// preinit: the recorder, for its window (the preinit hook runs this in the background).
pub(crate) async fn early(hw: &Hw, steps: &mut Steps) {
    let c = hw.config();
    let s = slot::linux_slot(&hw.dev(&c.initramfs_run), &hw.cmdline_sources());
    let rec = Recorder {
        dev: hw.dev("/dev"),
        sys: hw.dev("/sys"),
        proc_uptime: hw.dev("/proc/uptime"),
        cpu_dir: hw.dev("/sys/devices/system/cpu"),
        part: format!("boot_{}", s.letter()),
        offset: c.recorder_offset,
        max: c.recorder_max,
        window: c.recorder_window,
        vendor_log: hw.dev(&c.vendor_log),
        tmp: hw.dev("/tmp"),
    };
    steps.result("recorder", rec.record().await);
}

/// S12: the module helper, the Wi-Fi's rules, board.json, then the vendor drivers.
pub(crate) async fn hardware(hw: &Hw, steps: &mut Steps) {
    let c = hw.config();
    hw.mark("hw-start");

    // the kernel's module helper once its table is made (~2 s; FINDINGS 163)
    match hw.guard() {
        None => steps.failed("modprobe-guard", "no module directory for the running kernel"),
        Some(g) => {
            let g2 = g.clone();
            let lines =
                tokio::task::spawn_blocking(move || g2.fresh_table().map(|t| t.lines().count().saturating_sub(1)))
                    .await
                    .ok()
                    .flatten();
            let allow = c.autoload_allow.iter().map(|a| hw.dev(a)).find(|a| a.exists());
            let helper = hw.dev(&c.modprobe_helper);
            if let Some(a) = allow {
                steps
                    .skipped("modprobe-guard", format!("{} is there: the kernel's helper stays as it is", a.display()));
            } else if !f50_core::exec::executable(&helper) {
                // never a helper that is not there: every on-demand load would fail
                steps.failed(
                    "modprobe-guard",
                    format!("{} is not installed: the kernel's helper stays", helper.display()),
                );
            } else {
                let r = hw
                    .platform()
                    .sysfs()
                    .write("/proc/sys/kernel/modprobe", &format!("{}\n", c.modprobe_helper.display()));
                steps.result(
                    "modprobe-guard",
                    r.map(|()| {
                        format!("the kernel's helper; {} names and aliases not loaded on demand", lines.unwrap_or(0))
                    }),
                );
            }
        }
    }

    // the rules first, then the chip: with the database and the country in place before the phy appears, netifd's own
    // start of hostapd already runs under them
    let fw: Vec<PathBuf> = ["/lib/firmware", "/usr/lib/firmware"].iter().map(|d| hw.dev(d)).collect();
    steps.result("regdb", wcn::load_regdb(&hw.dev("/sys"), &fw).await);
    match board::check(&hw.dev("/etc/board.json"), &hw.dev("/bin/board_detect")).await {
        Ok(true) => {
            steps.done("board-json", "board.json was not valid: made again by board_detect (wireless settings kept)")
        }
        Ok(false) => steps.skipped("board-json", "valid"),
        Err(e) => steps.failed("board-json", e.message()),
    }
    match hw.platform().uci().get("wireless", "radio0", "country").await {
        Ok(Some(cc)) if !cc.is_empty() => steps.result("country", wcn::set_country(&cc).await),
        Ok(_) => steps.skipped("country", "none configured"),
        Err(e) => steps.failed("country", e.message()),
    }
    hw.mark("hw-wifi-rules");

    // the chip before the vendor extras (ten modprobes and the Mali GPU held it back ~2 s): netifd's own start of
    // hostapd needs the phy, and the rules above are already in place for it
    match hw.platform().modules().module_dir().and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned())) {
        Some(krel) => {
            order::load_wifi(hw.platform(), &krel, steps).await;
            hw.mark("hw-wifi");
            order::load_extra(hw.platform(), &krel, steps).await;
        }
        None => steps.failed("modules", "no module directory for the running kernel"),
    }
    hw.mark("hw-modules");
}

async fn management_ready(hw: &Hw) -> Result<()> {
    let platform = hw.platform();
    let netifd = platform.netifd();
    let (system, lan) = tokio::try_join!(platform.call("f50.system", "status", &Value::Null), netifd.status("lan"))?;
    if system.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(Error::failed("f50.system status did not succeed"));
    }
    let lan = lan.filter(is_up).ok_or_else(|| Error::failed("management LAN is down"))?;
    // Both the Wi-Fi access point and the USB network use the management LAN. No attached client is required.
    let management_ips: Vec<IpAddr> = ["ipv4-address", "ipv6-address"]
        .into_iter()
        .flat_map(|family| addresses(&lan, family))
        .filter_map(|address| address.split('/').next()?.parse::<IpAddr>().ok())
        .filter(|ip| !ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast())
        .filter(|ip| !matches!(ip, IpAddr::V6(v6) if v6.is_unicast_link_local()))
        .collect();
    if management_ips.is_empty() {
        return Err(Error::failed("management LAN has no usable address"));
    }

    let device = device_of(&lan).ok_or_else(|| Error::failed("management LAN has no device"))?;
    let bridge_ports = hw.dev(format!("/sys/class/net/{device}/brif"));
    let mut ports = if bridge_ports.is_dir() {
        std::fs::read_dir(&bridge_ports)
            .map_err(|e| Error::io("read management LAN ports", &e))?
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect::<Vec<_>>()
    } else {
        vec![device]
    };
    ports.retain(|port| {
        platform.sysfs().read(format!("/sys/class/net/{port}/flags")).is_some_and(|flags| {
            u32::from_str_radix(flags.trim_start_matches("0x"), 16)
                .is_ok_and(|flags| flags & (libc::IFF_UP as u32) != 0)
        })
    });
    // br-lan can come up empty. A USB gadget counts once bound, even while its peer is disconnected.
    if !ports.iter().any(|name| !matches!(name.as_str(), "usb0" | "rndis0")) {
        let usb = platform.call("f50.usb", "get", &Value::Null).await?;
        let mode = usb.pointer("/data/net_current").and_then(Value::as_str);
        let ready = ports.iter().any(|name| {
            matches!(
                (name.as_str(), mode),
                ("usb0", Some("ncm" | "ecm" | "multi")) | ("rndis0", Some("rndis" | "multi"))
            )
        });
        if !ready {
            return Err(Error::failed("management LAN has no ready network port"));
        }
    }

    let web = platform.uci().section("uhttpd", "main").await?.ok_or_else(|| Error::not_found("uhttpd main"))?;
    for (scheme, option) in [("https", "listen_https"), ("http", "listen_http")] {
        let listeners = web.list(option);
        for binding in listeners.iter().flat_map(|listen| listen.split_whitespace()) {
            let (bind_ip, port) = if let Ok(addr) = binding.parse::<SocketAddr>() {
                (Some(addr.ip()), addr.port())
            } else if let Ok(port) = binding.parse::<u16>() {
                (None, port)
            } else {
                continue;
            };
            for &ip in &management_ips {
                if bind_ip.is_some_and(|bind| bind != ip && !(bind.is_unspecified() && bind.is_ipv4() == ip.is_ipv4()))
                {
                    continue;
                }
                let endpoint = SocketAddr::new(ip, port);
                // uhttpd generates a device-local certificate. The probe starts at the assigned management address.
                let page = Cmd::new("uclient-fetch")
                    .args(["-q", "--no-check-certificate", "-O", "-"])
                    .arg(format!("{scheme}://{endpoint}/"))
                    .timeout(Duration::from_secs(3))
                    .max_output(4096)
                    .ok()
                    .await;
                if page.is_ok_and(|body| !body.trim().is_empty()) {
                    return Ok(());
                }
            }
        }
    }
    Err(Error::failed("uhttpd did not serve a page on the management LAN"))
}

/// S99: keep the existing trial and fallback state until the local management plane comes up.
pub(crate) async fn post(hw: &Hw, steps: &mut Steps) {
    let mut last_error = Error::timeout("local management");
    let ready = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            match management_ready(hw).await {
                Ok(()) => return,
                Err(error) => last_error = error,
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
    if ready.await.is_err() {
        hw.mark("boot-management-FAILED");
        steps.fatal("boot-management", last_error.message());
        return;
    }
    steps.done("boot-management", "f50.system and the LAN management page respond");
    match hw.mark_boot_good().await {
        Ok(o) => steps.done("boot-good", format!("{o:?}")),
        Err(e) => steps.fatal("boot-good", e.message()),
    }
}
