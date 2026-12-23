//! The routed WAN path reported by netifd and a fresh check of its downlink.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use f50_core::Result;
use f50_platform::{Platform, netifd};
use serde_json::Value;
use tokio::net::TcpSocket;
use tokio::task::JoinSet;

#[derive(Debug)]
pub(crate) struct Uplink(Vec<Path>);

#[derive(Debug)]
struct Path {
    interface: String,
    device: String,
    source: IpAddr,
    gateway: Option<String>,
    uptime: Option<u64>,
}

impl Uplink {
    pub async fn current(platform: &Platform, lan: &str) -> Result<Option<Self>> {
        let interfaces = platform.netifd().dump().await?;
        let mut paths = Vec::new();
        for (default, key) in [("0.0.0.0", "ipv4-address"), ("::", "ipv6-address")] {
            let path = interfaces
                .iter()
                .filter(|v| {
                    netifd::is_up(v) && v["pending"] != Value::Bool(true) && v["interface"].as_str() != Some(lan)
                })
                .filter_map(|v| {
                    let route = v["route"]
                        .as_array()?
                        .iter()
                        .find(|r| r["target"].as_str() == Some(default) && r["mask"].as_u64() == Some(0))?;
                    let source = v[key].as_array()?.iter().find_map(|a| {
                        let ip: IpAddr = a["address"].as_str()?.parse().ok()?;
                        (!ip.is_unspecified()
                            && !ip.is_loopback()
                            && match ip {
                                IpAddr::V4(ip) => !ip.is_link_local(),
                                IpAddr::V6(ip) => !ip.is_unicast_link_local(),
                            })
                        .then_some(ip)
                    })?;
                    Some((
                        route["metric"].as_u64().unwrap_or(0),
                        Path {
                            interface: v["interface"].as_str()?.into(),
                            device: netifd::device_of(v)?,
                            source,
                            gateway: route["nexthop"].as_str().map(str::to_owned),
                            uptime: v["uptime"].as_u64(),
                        },
                    ))
                })
                .min_by_key(|(metric, _)| *metric);
            if let Some((_, path)) = path {
                paths.push(path);
            }
        }
        Ok((!paths.is_empty()).then_some(Self(paths)))
    }

    pub fn same_path(&self, previous: &Self) -> bool {
        previous.0.iter().all(|old| self.0.iter().any(|now| now.matches(old)))
    }

    /// Only used with the interception removed. A TCP handshake checks that
    /// packets come back, even if the modem has already published a route.
    pub async fn reachable(&self) -> bool {
        let mut checks = JoinSet::new();
        for path in &self.0 {
            let source = path.source;
            let targets = if source.is_ipv4() {
                [SocketAddr::from(([223, 5, 5, 5], 53)), SocketAddr::from(([1, 1, 1, 1], 443))]
            } else {
                [
                    SocketAddr::from(([0x2400, 0x3200, 0, 0, 0, 0, 0, 1], 53)),
                    SocketAddr::from(([0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111], 443)),
                ]
            };
            for target in targets {
                checks.spawn(async move {
                    let socket = if source.is_ipv4() { TcpSocket::new_v4()? } else { TcpSocket::new_v6()? };
                    socket.bind(SocketAddr::new(source, 0))?;
                    socket.connect(target).await.map(drop)
                });
            }
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(result) = checks.join_next().await {
                if matches!(result, Ok(Ok(()))) {
                    return true;
                }
            }
            false
        })
        .await
        .unwrap_or(false)
    }
}

impl Path {
    fn matches(&self, previous: &Self) -> bool {
        self.interface == previous.interface
            && self.device == previous.device
            && self.source == previous.source
            && self.gateway == previous.gateway
            && !self.uptime.zip(previous.uptime).is_some_and(|(now, then)| now < then)
    }
}
