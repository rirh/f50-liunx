# f50-proxy

The proxy engine (代理与分流) of the ZTE F50 on OpenWrt is **One Node's client core** — `one-node/app/client`
(`/Users/zh/Documents/workspaces/voh/one/one-node`), the same native Go engine used by the One Node desktop and phone apps. It supports OnLink, VLESS, VMess, Trojan, Shadowsocks, Hysteria2, Hysteria, TUIC, AnyTLS, NaiveProxy, ShadowTLS, WireGuard, SOCKS, HTTP/HTTPS and SSH. This directory only builds it for the
router; f50d's `f50-proxy` crate drives it over a token-protected loopback API. The contract between engine, f50d and
the web pages is [DESIGN.md](DESIGN.md); §1 is the engine.

## Build

```sh
make device    # dist/f50-proxy-linux-arm64: CGO_ENABLED=0 GOOS=linux GOARCH=arm64, -trimpath -s -w
make build     # host binary dist/f50-proxy, for `check` and trying the API locally
make test      # the client core's go vet + go test ./... (the tests bind loopback ports)
make device VERSION=0.2.0             # stamps the release (default 0.1.0)
make device ONE_NODE=/path/to/one-node   # where the one-node checkout is
```

The build stamps three things into the client core:

| ldflag | value | what it does |
|---|---|---|
| `main.appVersion` | `$(VERSION)` | the release: `status.version`, the UA's version |
| `internal/app.Product` | `F50Proxy` | the UA's product token, `F50Proxy/<ver> <arch>`; One Node's gateway calls the client `One Node F50` (policy id `one-node-f50`) |
| `internal/device.Model` | `ZTE F50` | `X-Device-Model` |

On OpenWrt the core tells subscription gateways `X-Device-OS: OpenWrt`, `X-Ver-OS` (`DISTRIB_RELEASE`) and an
`X-HWID` hashed from `/etc/machine-id`, else the eMMC CID (`/sys/block/mmcblk0/device/cid`).

What the router needs from the core — `mode: "gateway"` (tproxy inbound, SO_MARK on every socket, bootstrap DNS),
`Conn.source`, the rule-set disk cache, the probe cap, the raw ICMP fallback, the info/trouble log split — lives in
one-node (`internal/nativegateway`, `internal/netmark`, `internal/engine`, …); DESIGN.md §1 lists it. Change the engine
in the shared client.

## Gateway recovery

Build the proxy with matching One Node app and core revisions. The
controller changes also require a new `f50d`. Older engines omit
`health.reality_auth_failed`, so an updated controller still relies on
the usual refresh schedule with them.

- In compatible DNS mode the proxy checks eligible TLS destinations
  against protected IPv4 answers through the selected exit. Only a public
  answer matching the existing proxy policy can replace a stale address.
  Starting, stopping or restoring interception clears dnsmasq's cache.
  Each LAN device still maintains its own application and DNS caches.
- Repeated REALITY authentication failures on the selected node allow
  `f50d` to fetch its official One Node subscription. The controller
  checks the replacement before applying it and preserves the selected
  node, chain references, SOCKS ports and route settings. Attempts are
  limited to once per subscription every five minutes. This path requires
  an enabled proxy, a nonzero refresh interval, no front proxy on the
  selected node and `fail_closed` off. It works independently of the
  automatic node switch setting.
- A confirmed QUIC request to UDP 443 on a TCP-only exit can receive
  a rate-limited ICMP port-unreachable response on its LAN interface.
  This requires packet information and `CAP_NET_RAW`. Applications
  decide whether to retry over TCP. Connection history marks a successful
  send with `quic_rejected`. The status log counts these replies separately.
- On the selected single-hop OnLink route, a failed QUIC path recovery
  can start a 30-second TCP cooldown for new traffic, including DoH and
  health checks. An OPEN already sent is never repeated. Look for
  `onlink: QUIC recovery` and `transport=tcp_fallback` in the core log.

## On the device

Installed as `/opt/f50/bin/f50-proxy`, run always by procd (`f50d/openwrt/init.d/f50-proxy`, respawn):

```sh
f50-proxy serve --listen 127.0.0.1:17891 --token-file /etc/f50d/proxy/token \
  --log /var/log/f50-proxy/core.log --loglevel warning --info-stdout \
  --cache-dir /etc/f50d/proxy/rulesets --probe-limit 3 \
  --local-socks-listen 0.0.0.0 --local-socks-mark 255
```

`--local-socks-*`: the nodes' 本地 SOCKS5 ports (a node's own SOCKS5 port, turned on in the node editor) listen on
every address, so LAN and USB devices can use them as their proxy (fw4 rejects input from the cellular WAN), and
their node connections carry the gateway mark so the interception of the router's own traffic never catches them.

The subscription gateway issues an OnLink password for the router's device slot. Each `onlink://` URL carries that password in its userinfo, and the engine uses it to authenticate the TLS or REALITY connection.

For sequential reuse, build `f50-proxy` from matching One Node `app` and `core` revisions that include the feature.
Update both checkout pins in [the firmware release workflow](../.github/workflows/release.yml) once those revisions
are published. For a device already running OpenWrt, `make deploy-proxy ONE_NODE=/path/to/one-node` updates just the
proxy service and binary.

Upgrade the server and node runtime before the F50 engine and console. Refresh the subscription after updating the binary.
OnLink requires `wire=3`. Replace any old manually saved links. QUIC is preferred when the direct endpoint has both
`quicPort` and `quicSni`. A network failure during QUIC setup can fall back to wire 3 TCP.
The shared core advertises `onlink`, `onlink-wire-3` and `onlink-quic`, with `onlink-warm` and `onlink-bulk-reuse` for the optional features. The gateway adds `warm=1` and `bulkReuse=1` when the node advertises the corresponding capability. The native client applies bulk reuse on higher-latency TCP connections.

f50d writes the token file (0600) before the service starts. The engine is idle until f50d sends `/v1/start` with
`mode: "gateway"`; f50d then installs the nftables table `inet f50_proxy` and the fwmark-1 policy route that bring
LAN (and optionally the router's own) traffic to the tproxy port, and removes them before `/v1/stop`. The engine
needs root (`CAP_NET_ADMIN` for `IP_TRANSPARENT` and `SO_MARK`). `--log` writes `core-<date>.log`, seven days kept.

`f50-proxy check --links file --mode proxy` checks the links in a file. `f50-proxy version` prints the product token and `engine=one-core`.
