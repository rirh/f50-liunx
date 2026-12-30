# Proxy and split routing (代理与分流) on the F50 — design contract

Three pieces, one contract. Each piece is built against this document; change it here first.

```text
LAN client ─► br-lan ─► nft table inet f50_proxy (prerouting, tproxy) ─┐
router's own traffic ─► nft output (mark 1) ─► ip rule fwmark 1 → lo ─┤
                                                                      ▼
                     f50-proxy = one-node client core (Go, One Core)  tproxy inbound :17892
                     loopback control API 127.0.0.1:17891 ◄── f50d crate f50-proxy (ubus f50.proxy)
                     every outbound socket: SO_MARK 0xff (never intercepted again)   ▲
                                                                     f50-web /proxy pages (uhttpd /ubus)
```

Built from `one-node` (`/Users/zh/Documents/workspaces/voh/one/one-node`): the engine is One Node's client core
`app/client` itself (with the shared `core/rulespec`), nothing vendored; the f50d crate takes the role of the Tauri
shell (`app/src-tauri`: profile, configs, groups, failover); the pages are `web/src/app/pc` rebuilt in f50-web's own
design system.

## 1. Engine: One Node's client core (`one-node/app/client`), built as `f50-proxy`

- No Go code lives here. The engine is `github.com/voh/one-node/app/client` (One Node PC's core, also the phones'),
  built for the router by `f50-proxy/Makefile` (`ONE_NODE`, default `/Users/zh/Documents/workspaces/voh/one/one-node`):
  `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "-s -w -X main.appVersion=<v>
  -X …/internal/app.Product=F50Proxy -X '…/internal/device.Model=ZTE F50'"` → `f50-proxy/dist/f50-proxy-linux-arm64`,
  installed on the device as `/opt/f50/bin/f50-proxy`. A change to the engine is a change in one-node.
- Runs always (procd service `/etc/init.d/f50-proxy`, respawn):
  `f50-proxy serve --listen 127.0.0.1:17891 --token-file /etc/f50d/proxy/token --log /var/log/f50-proxy/core.log
  --loglevel warning --info-stdout --cache-dir /etc/f50d/proxy/rulesets --probe-limit 3
  --local-socks-listen 0.0.0.0 --local-socks-mark 255`. The gateway supplies the router's device password in
  its OnLink subscription links. The 本地 SOCKS5 ports listen on every address, which fw4 keeps to the LAN and USB zones, and
  their node connections carry the gateway mark.
  The token file is written by f50d (0600, 32 hex chars) before the service starts. It is idle until `/v1/start`.
- The loopback API is the client's (`/v1/status`, `/v1/start`, `/v1/stop`, `/v1/connections`,
  `/v1/connections/close`, `/v1/logs`, `/v1/probe`, `/v1/subscription`, `/v1/rules/check`, `/v1/rules/convert`, `/v1/rules/explain`,
  `/v1/groups`, `/v1/groups/select`, `/v1/groups/test`, `/v1/shutdown`; the PC's `/v1/local-socks*` are unused here),
  Bearer token, envelope `{"ok":true,"data":…}` / HTTP 422 `{"ok":false,"error":"…"}`, every reply with
  Content-Length. `status.version` is the stamped release.

### What the client core does for the router

1. **`mode: "gateway"`** ( `proxy` and the PC's `tun` exist too, f50d sends `gateway`). Inbounds:
   - `mixed`: SOCKS5+HTTP on `127.0.0.1:<port>` (default 17890), as before.
   - `tproxy`: `dokodemo-door`, listen `::` (dual stack), port `tproxy_port` (default 17892), `network: "tcp,udp"`,
     `followRedirect: true`, `streamSettings.sockopt.tproxy: "tproxy"`, sniffing `["http","tls","quic"]`
     (`routeOnly: false`, as the TUN).
   - DNS: f50d sends `dns_mode: "compatible"` for gateway starts and rule previews. In rule and global modes
     the core keeps protected DNS and returns real IPv4 answers. A Fake-IP lease would belong to dnsmasq's
     upstream source address and could not be restored for the LAN client using the answer. Direct mode
     still disables DNS protection in the core.
   - Every outbound (proxy, `node:*`, via/fragment hops, direct, dns-out; block needs none) gets
     `streamSettings.sockopt.mark: <mark>` (`mark`, default 255) so the nftables rules never catch the engine itself.
   - Node server domains are resolved to IPv4 before the start (`resolveServers`, as for the TUN), through the
     bootstrap DNS `223.5.5.5`/`119.29.29.29` on marked sockets (`internal/netmark`): dialing the node by name would
     loop through the interception. The core's own sockets (rule-set downloads, `tcp`/`icmp` probes, URL probes'
     instances) carry the mark and resolve the same way while a gateway runs.
   - `fixedRoute`: inbound `tproxy` with port 53 → `dns-out` (DNS from LAN clients and from dnsmasq's upstream queries
     is answered by the core's DNS with the split, cn domains by `223.5.5.5` DoH direct, the rest by `1.1.1.1` DoH through
     the node). The TUN-only IPv6 block does not apply to `tproxy`.
   - `StartRequest` fields: `tproxy_port` (int), `mark` (int), `probe_url` (the delay test's target for groups and
     the node check). Mode `gateway` needs no root beyond what the
     service has (it runs as root under procd; `CAP_NET_ADMIN` for IP_TRANSPARENT/SO_MARK).
2. **`Conn.source`**: the client address (IP only) of every connection, from the inbound's source.
3. **Subscription fetch headers**: `User-Agent: F50Proxy/<ver> <arch>` (the product token stamped as `app.Product`;
   also on 配置 and rule-set downloads), `X-Device-OS: OpenWrt`, `X-Ver-OS` (`DISTRIB_RELEASE` of
   `/etc/openwrt_release`), `X-Device-Model: ZTE F50` (stamped `device.Model`), `X-HWID` = hashed `/etc/machine-id`,
   else the eMMC CID (`/sys/block/mmcblk0/device/cid`; stock OpenWrt has no machine-id), hashed as on the PC. One Node's gateway calls the client
   `One Node F50` (policy id `one-node-f50`) and refuses it without X-HWID once its client policy is enforced.
   F50 sends `fresh: true` to `/v1/subscription`. Each fetch asks the server to revalidate and skip storage.
   When a node is active, it goes through that node first. A transport failure retries once through marked
   direct sockets and DNS. A failed update records the error and retains the installed nodes.
4. Rule sets: the client's built-in ones; the remote catalogue base comes from `rule_sets` in the start request
   (f50d's default: `https://marseo.eu.org/api/v1/one/rules/`); kept with their ETag under `--cache-dir`, so a boot
   without network still has them.
5. **Delay tests**: `--probe-limit 3` limits simultaneous URL probes; f50d keeps to the same
   number. ICMP probes fall back to a raw socket as root (OpenWrt's `ping_group_range` admits no group).
6. **本地 SOCKS5**: a node may have its own SOCKS5 port (`local_socks: {port}` in the profile, from 1080 when none is
   given); what reaches it leaves through that node and its front nodes, whatever is selected or whether the proxy
   is on. f50d sends the whole set to `/v1/local-socks` on every change, and again when `GET /v1/local-socks` shows
   the engine lost it (it restarted). A subscription refresh carries a port over by the node's name.
7. **Logs**: `--info-stdout` puts trouble (warnings and errors) on stderr and the rest on
   stdout, so procd files them as `daemon.err` / `daemon.info`. The core's own lines read `one-node-client: …`.

## 2. f50d crate `f50-proxy`, ubus object `f50.proxy`

Depends on `f50-core` (and `f50-platform` if it needs procd/services). Talks to the engine with a small HTTP/1.1
client over `tokio::net::TcpStream` (request with Content-Length, read the reply's Content-Length body; 30 s bound).
Owns:

- **State** in `<state>/proxy/` (`/etc/f50d/proxy/`, 0700): `profile.json` (0600, holds links = credentials),
  `token` (0600). Written through `f50_core::fsx`.
- **Supervisor task**: every 5 s, `GET /v1/status`. Desired on and engine not running (engine restarted, first
  boot) → send the start request again, then (re)apply the firewall. Desired off → firewall removed, `/v1/stop`.
  Subscription refresh every `subscription_refresh_hours` (0 = never). In gateway mode a burst of three selected
  proxy dial or DoH timeouts across multiple destinations within 5 s expedites a health check. The engine confirms
  a miss through an independent target and retries on a fresh transport before reporting the node down.
  With auto failover enabled, f50d tests up to 12 same-subscription alternatives (local nodes for a local node)
  per round, with up to six probes in flight and a 10 s deadline. The physical entry is the last front
  hop, or the node itself. TCP ports on one host share a 90 s cooldown. Native UDP and OnLink with QUIC
  available have separate groups. Prefer distinct entries and include another transport in the first
  batch when available. If all other options fail, a cooling entry can be checked again.
  A candidate must forward two independent requests with a 2 s gap. When a TCP-only exit qualifies first,
  wait at most 60 ms within the original deadline for probes already in flight. Prefer a UDP-capable
  final hop if its confirmation delay is within 30 ms of the best TCP-only result. The optional switch
  source is `failover` for the supervisor and `selection` for a profile selection. Recheck the selection and run before
  `/v1/switch`. A full reapply covers older engines or an unconfirmed switch. Retry after 10 s when none
  qualified and allow 30 s after a switch. Manual selection ignores cooldowns.
- **Firewall** (only while running; removed on off and at f50d shutdown):
  - `nft -f` a whole table `inet f50_proxy` (replace atomically: `delete table` + definition in one file):
    - sets: `bypass4`/`bypass6` (private, loopback, link-local, multicast, CGNAT `100.64.0.0/10`, reserved),
      `lan_if` (ifname: the LAN bridge `br-lan` plus the USB network interface when it is bridged elsewhere — read from
      UCI/netifd), `bypass_mac` (ether_addr, from settings).
    - `prerouting` (filter, hook prerouting, priority mangle): `meta mark 0xff return`; packets on `lo` with mark 1
      (the router's own, re-routed) or on `@lan_if` continue, everything else returns; `ether saddr @bypass_mac return`;
      LAN TCP connections marked by transparent capture return before TPROXY in the original direction.
      The capture filter sets conntrack bit `0x40000000` at priority -160 on the first packet so that
      REDIRECT can run at dstnat. The kill-switch drops those packets before local delivery, respecting the MAC exemptions.
      For remaining traffic, `udp/tcp dport 53` to a non-local address → tproxy (before the bypass sets, so carrier DNS on 10.x is still
      split); `fib daddr type local return`; `ip daddr @bypass4 return`; `ip6 daddr @bypass6 return`;
      `meta l4proto {tcp,udp} meta mark set 1 tproxy ip to 127.0.0.1:17892 accept` and
      `… tproxy ip6 to [::1]:17892 accept`.
    - `output` (route, hook output, priority mangle) exempts mark 0xff. With `intercept_router` off, only dnsmasq's
      non-local upstream TCP/UDP 53 queries are marked for interception. Local names and leases stay with dnsmasq.
      With it on, all router DNS uses the same rule, followed by the bypass returns and the general TCP/UDP mark.
      Once interception starts, f50d asks procd to send dnsmasq SIGHUP to discard cached pre-proxy answers.
  - Policy routing: `ip rule add fwmark 1 lookup 117 pref 1170` and `ip route replace local default dev lo table 117`,
    the same with `ip -6`. (Check table 117 / pref 1170 are unused by f50-data/f50-net.)
  - Order on start: engine `/v1/start` OK → routes/rules → nft. On stop: nft → rules/routes → `/v1/stop`. A failed
    step undoes the earlier ones and reports `failed`.

### Profile (`profile.json`, returned whole by `profile`)

```jsonc
{
  "enabled": false,
  "routing": "rule",                    // "rule" 智能分流 | "global" 全局代理 | "direct" 全部直连
  "selected": "s1-3",                   // node id or null
  "subscriptions": [{
    "id": "s1", "name": "机场", "url": "https://…",
    "title": "Profile-Title or null",
    "usage": {"upload": 0, "download": 0, "total": 0, "expire": 0} /* or null */,
    "updated_at": 1763280000,           // unix seconds or null
    "error": null,                      // last refresh error or null
    "nodes": [Node]
  }],
  "local_nodes": [Node],                // ids "L1", "L2", …
  "configs": [Config],                  // configs[0] is the built-in {"id":"default","builtin":true,…}, never stored
  "active_config": "default",
  "group_selections": {"default": {"<group>": "<node name>"}},
  "settings": {
    "intercept_router": true,           // the router's own traffic goes through the proxy too
    "youtube_tcp": false,               // prefer TCP for YouTube over OnLink
    "bypass_macs": ["aa:bb:cc:dd:ee:ff"],
    "probe_url": "http://www.gstatic.com/generate_204", // 测速: warm-up request, then the timed one on the same connection
    "subscription_refresh_hours": 12,   // 0 = never
    "rule_sets_url": "https://marseo.eu.org/api/v1/one/rules/",
    "auto_failover": true,
    "fail_closed": false,               // kill-switch: drop WAN traffic instead of direct fallback while enabled
    "log_level": "warning"              // error | warning | info | debug
  }
}
```

- `Node`: `{"id","name","kind","protocol","server","port","link","summary","problem":null|string,"warnings":[],"via":null|id}`
  (the engine's `Node` plus `id` and `via`). Subscription node ids are `<sub id>-<n>` (1-based); after a refresh the
  selection follows the node's name. Names are made unique across all nodes (`name (2)`) before they reach the engine,
  because rules and groups refer to nodes by name. An optional `onlink_quic_port` indicates that the
  node advertises a QUIC listener. The connection's `onlink_carrier` shows the actual transport.
- `Config` holds `id`, `name`, `text`, `url`, `updated_at`, `builtin`, `pending_import` and the last check in `info`.
  The editor, storage, rule checks and gateway all use the same One Node YAML in `text`. The start request
  carries that YAML under the historical wire key `rules_json`. The daemon embeds `crates/f50-proxy/src/default.yaml`
  from its Rust workspace. The ordered document mirrors One Node's default, keeps the early no-resolve rules,
  then resolves remaining names for LAN and China IP routing and uses the selected node for all other traffic.
- The engine's `/v1/rules/convert` accepts pasted text, file contents or one explicit URL. It downloads a URL
  first and imports the resulting content exactly as it would local text. The Web UI previews the returned
  YAML and saves that snapshot. Only the submitted subscription URL is kept as update metadata.
  Updates repeat the import. Old documents are converted with `projection` to preserve existing fallback
  behavior. If conversion or checking fails, the original remains available with `pending_import: true`.
  A release with this importer requires a matching One Node client core, f50d and console.
- Rule API 4 adds `ip_asn` and `user_agent`. The client loads the requested origin ASNs from the embedded
  IPtoASN IPv4/IPv6 index during rule compilation. Shadowrocket `IP-ASN` with `no-resolve` only uses
  destination addresses already available. An earlier resolve step can supply those addresses.
  `USER-AGENT` matches the visible first HTTP request on a TCP connection with case-insensitive
  `*` and `?` wildcards. TLS, CONNECT and QUIC supply no application User-Agent.
  The console's rule preview runs on the gateway using the current YAML draft and optional sample header.
  It does not connect to the target or resolve a target name. Use a literal address to preview an ASN.
- `RulesInfo`: the engine's `/v1/rules/check` reply `{"final","groups","source","rules","warnings"}`.

### Methods

Access: `R` = `f50-read`, `W` = admin. Everything that shows links, hosts or client addresses is `W`.

| method | access | request | reply `data` |
|---|---|---|---|
| `status` | R | – | `Status` (below); also a live topic `proxy` every 2000 ms |
| `profile` | W | – | `Profile` |
| `set` | W | `enabled?` bool, `routing?` enum, `selected?` id, `active_config?` id | `Status` (applies at once: restarts the engine with the new start request when enabled) |
| `settings_set` | W | `intercept_router?` bool, `youtube_tcp?` bool, `bypass_macs?` (comma list, may be empty), `probe_url?`, `subscription_refresh_hours?` 0-168, `rule_sets_url?`, `auto_failover?` bool, `fail_closed?` bool, `log_level?` enum | `Profile.settings` (re-applies firewall/engine when running) |
| `subscription_add` | W | `url`, `name?` | job; result `{"id","nodes":n}` |
| `subscription_update` | W | `id` (or `"all"`) | job; result `{"updated":n,"failed":n}` |
| `subscription_set` | W | `id`, `name?`, `url?` | `Profile` |
| `subscription_remove` | W | `id` | `Profile` |
| `node_inspect` | W | `text` (one or more share links, Body ≤ 200000) | `{"nodes":[Node without id/via]}` (each with its `problem`) |
| `node_save` | W | `id?` (absent = new local node), `link`, `name?`, `via?` (node id or empty) | `Node` |
| `node_delete` | W | `id` (local nodes only) | `Profile` |
| `local_socks` | W | — | `{"ports":[{id,port,running,error?}],"listen"}` (the engine's) |
| `local_socks_set` | W | `id`, `enabled`, `port?` (1024–65535; absent: its current one, else the first free from 1080) | `{"node":Node,"local_socks":…}`; refused when another node or the engine has the port |
| `probe` | W | `id`, `method?` `url`/`tcp`/`icmp` | `{"ms":n}` (`failed` with the reason when it does not answer) |
| `group_select` | W | `group`, `node` | `[GroupStatus]` (remembered in `group_selections`) |
| `group_test` | W | `group` | `[GroupStatus]`, or `{job}` for a group of more than 4 members while the engine is off. When off, one group is tested at a time with up to 2 probes in flight. |
| `config_import` | W | either `text` or `url`, optional `default_outbound` | `{"text"}` with One Node YAML, no save |
| `config_save` | W | `id?`, `name`, `text` (YAML ≤ 256000 characters), `url?` | `Config` (refused with the engine's error when the rules do not check) |
| `config_delete` | W | `id` (not `default`; the active one falls back to `default`) | `Profile` |
| `config_fetch` | W | `url` | same as `config_import` with a URL |
| `rules_check` | W | `text` (YAML) | `RulesInfo` |
| `rules_explain` | W | `text` (YAML), `target`, `user_agent?`, `id?` | matching source and label, outbound, optional group, DNS dependency and warnings |
| `connections` | W | – | `{"epoch","active":[Conn],"closed":[Conn]}` |
| `connections_close` | W | `id` (`0` = all) | `{"closed":n}` |
| `logs` | W | `epoch?`, `after?` | `{"epoch","next","lines":[LogLine]}` |

```jsonc
// Status
{
  "enabled": true, "state": "running",   // "off" | "starting" | "running" | "error"
  "error": null,                          // why it is not running, for people
  "routing": "rule", "config": "default",
  "node": {"id": "s1-3", "name": "香港 01"}, // or null
  "since": 1763280000,                    // unix seconds or null
  "up": 0, "down": 0,                     // bytes since start (engine counters)
  "mem": 0, "engine": "0.1.0",
  "intercept_router": true,
  "fail_closed": false,
  "blocked": false,
  "gateway": {"queue_drops":0,"budget_drops":0,"flow_drops":0,"youtube_tcp":false,"quic_blocks":0}, // or null
  "groups": [GroupStatus],
  "health": null                          // the engine's Health passthrough or null
}
// GroupStatus {"name","type":"select|urltest|fallback","selected","nodes":[{"name","delay_ms":null|n,"alive"}]}
// Conn {"id","start","end","network","host","ip","port","protocol","inbound","outbound","group","up","down","source","rule?","failure_stage?","error?","node?","dial_phase?","onlink_carrier?","onlink_quic_fallback?","quic_rejected?","node_syn_retry_peak?"}
// node_syn_retry_peak is a lower bound sampled during a pending TCP handshake. Omission means no positive sample.
// LogLine {"seq","time","run","level","text"}
```

### Gateway diagnostics and YouTube transport

Use a client core with `gateway_api >= 1` before enabling `youtube_tcp`. The daemon checks support before saving
the change. Changing the setting restarts a running gateway and clears the counters. After routing, the gateway
blocks identified QUIC on UDP 443 for youtube.com and googlevideo.com and their subdomains only when the selected
exit uses OnLink. Direct routes and other exits retain their normal behavior. A player may retry over TCP.
Intentional blocks are counted separately and do not penalize smart groups.

The three UDP drop counters count packets refused by the per-flow queue, shared byte budget and flow limit.
The gateway queues up to 32 data packets per flow or 8 serial DNS queries.
UDP/53 can use a reserve of 16 flows and 256 KiB beyond the ordinary UDP limits of 256 flows and 4 MiB.
Total admission is bounded at 272 flows and 4352 KiB of queued payload.
They exclude kernel drops and link loss. The public status omits device addresses. The admin traffic page
uses the existing connection snapshots for per-source and per-protocol rates. Short flows can age out of the
200-entry closed history between polls. Failure counts describe the retained history for the current run.

For the selected single-hop OnLink gateway, `health.stream_blocked` counts requests that encountered
stream pressure on this route. `health.pool_saturated` signals sustained local capacity failures.
The console displays a busy node separately from an unreachable one. Neither field changes failover
or kill-switch decisions.

For a comparison, keep the node and video fixed, restart playback at the same position after each change,
and compare player resolution, buffer health and stalls alongside the video rates and QUIC block count.
A download burst alone cannot establish the playback resolution.

## 3. Web: f50-web `/proxy` pages

A new sidebar group 代理 / Proxy between 连接 and 系统, all pages in `src/views/proxy/`, i18n `proxy` namespace (zh and
en), API in `src/views/proxy/api.ts` + `queries.ts` over `f50()` (`f50.proxy`), types in `types.ts` matching §2.

- `/proxy` 代理 — the box: on/off switch with state, node, uptime, speed (from `status` deltas), 分流 mode
  (智能分流 / 全局代理 / 全部直连 segmented control), current config, 连通性测试 (probe the selected node); then
  策略组 (each group: picker, delays, 测速) and 节点 (subscriptions as groups with update/edit/delete, usage and expiry;
  本地节点; per-node latency; select by click; 添加 opens the node editor).
- `/proxy/node?id=` 节点 — add/edit: 类型 (订阅 · OnLink · VLESS · VMess · Trojan · Shadowsocks · Hysteria2 · Hysteria · TUIC · AnyTLS · NaiveProxy · ShadowTLS · WireGuard · SOCKS · HTTP/HTTPS · SSH),
  paste links, the form fields of one-node's `node/form.ts` (build/parse share links), 前置代理 picker.
- `/proxy/rules` 分流 — configs list (默认 read-only, user configs, 使用中), import from text, file or URL
  (sing-box JSON, Shadowrocket or YAML), and one YAML editor with 策略组, 应用分流, 替换策略 and 检查.
- `/proxy/data` 连接 — 流量 (rates, totals, 60 s chart), 连接 (client source, host, route bar filter, search, sort,
  close one/all), 日志 (level filter, search, pause, copy). Poll every 1 s while visible.
- `/proxy/settings` 设置 — 代理本机流量, 不走代理的设备 (pick from the LAN clients the console already lists, or a
  MAC), 测速地址, 订阅自动更新, 规则集地址, 自动切换节点, 日志级别.

## Daemon notes (f50d crate `f50-proxy`)

- With `f50.capture`'s `use_proxy` enabled, f50d follows the local mixed listener via SOCKS5h. It sends
  `POST /v1/upstream` to the capture engine on route changes. Existing tunnels keep their route, while subsequent
  HTTP requests and new connections use the updated one. During fail-closed recovery the SOCKS target stays
  configured. `proxy_chained` requires both a running proxy and a matching upstream in the active capture engine.
- Routing table 117 and preference 1170 are unused elsewhere in `f50d/` and `systems/openwrt/overlay` (checked): kept.
- `Status.engine` is the engine's `/v1/status` field `version`, the release `f50-proxy/Makefile` stamps.
- `log_level`: the engine takes `--loglevel` on its command line, so f50d writes `/etc/f50d/proxy/log_level` and the
  init script passes it (default `warning`); a change restarts the service and the supervisor starts it again.
- The init script skips the start while `/etc/f50d/proxy/token` is missing; f50d's supervisor runs
  `/etc/init.d/f50-proxy start` after 3 ticks without an answer (at most every 5 min). If the engine itself stops
  answering, f50d removes interception unless `fail_closed` is enabled. If only the selected node fails, the engine
  keeps intercepting traffic and follows the configured routing policy. With `fail_closed` enabled, either failure
  activates `block_ruleset`, which drops non-local, non-bypass, unmarked WAN traffic and disables auto failover.
- `install.sh` installs the engine from `F50_PROXY_BIN` (env), the service always; `S20f50-proxy`/`K11f50-proxy`.
