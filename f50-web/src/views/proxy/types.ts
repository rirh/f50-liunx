/** `f50.proxy` replies (f50-proxy/DESIGN.md §2; the f50d crate `f50-proxy`). */

export type Routing = "rule" | "global" | "direct";
export type ProxyState = "off" | "starting" | "running" | "error";
export type LogLevel = "error" | "warning" | "info" | "debug";
export type GroupType = "select" | "urltest" | "fallback";

export type NodeKind =
  | "link"
  | "vless"
  | "vmess"
  | "trojan"
  | "ss"
  | "hy2"
  | "hysteria"
  | "tuic"
  | "anytls"
  | "naive"
  | "shadowtls"
  | "wireguard"
  | "socks5"
  | "http"
  | "ssh"
  | "";

/** A node as the engine read its share link, plus f50d's id and 前置代理. */
export interface ProxyNode {
  /** `<sub id>-<n>` for a subscription's, `L<n>` for a local one. */
  id: string;
  name: string;
  kind: NodeKind;
  protocol: string;
  server: string;
  port: number;
  link: string;
  /** Protocol and transport reported by One Core. */
  summary: string;
  /** Advertised listener. See the connection for the selected transport. */
  onlink_quic_port?: number | null;
  problem: string | null;
  warnings: string[];
  /** The id of the node this one connects through, or null. */
  via: string | null;
  /** 本地 SOCKS5: the node's own SOCKS5 port on the router's LAN, while on. */
  local_socks?: { port: number } | null;
}

/** How one node's 本地 SOCKS5 port runs. */
export interface LocalSocksPort {
  id: string;
  port: number;
  running: boolean;
  error?: string;
}

/** `local_socks`: the engine's ports and the address they listen on. */
export interface LocalSocksStatus {
  ports: LocalSocksPort[];
  listen?: string;
  /** The engine did not answer (the setting is saved and sent once it does). */
  error?: string;
}

/** `node_inspect`: a node the engine read, nothing saved (no id, no via). */
export type InspectedNode = Omit<ProxyNode, "id" | "via" | "local_socks">;

export interface Usage {
  upload: number;
  download: number;
  total: number;
  /** Unix seconds, 0 = never. */
  expire: number;
}

export interface Subscription {
  id: string;
  name: string;
  url: string;
  /** The provider's Profile-Title. */
  title: string | null;
  usage: Usage | null;
  updated_at: number | null;
  /** The last refresh's error. */
  error: string | null;
  nodes: ProxyNode[];
}

export interface RouteGroupInfo {
  name: string;
  type: GroupType;
  nodes: string[];
  interval?: number;
}

/** The engine's `/v1/rules/check` reply. */
export interface RulesInfo {
  /** proxy | direct | block | a node or group name. */
  final: string;
  groups: RouteGroupInfo[] | null;
  /** Rules that took effect (apps included). */
  source: number;
  rules: number;
  warnings: string[] | null;
}

/** Device-side routing preview. It never opens a connection to the supplied target. */
export interface RuleExplanation {
  target: string;
  source: "builtin" | "rule" | "app" | "final";
  label: string;
  outbound: string;
  port: number;
  network: string;
  group?: RouteGroupInfo;
  needs_dns: boolean;
  warnings: string[] | null;
}

export interface Config {
  id: string;
  name: string;
  /** The normalized One Node YAML document, independent of its import source. */
  text: string;
  url: string | null;
  updated_at: number | null;
  builtin: boolean;
  pending_import?: boolean;
  info: RulesInfo | null;
}

export interface ProxySettings {
  youtube_tcp?: boolean;
  intercept_router: boolean;
  bypass_macs: string[];
  probe_url: string;
  /** 0 = never. */
  subscription_refresh_hours: number;
  rule_sets_url: string;
  auto_failover: boolean;
  fail_closed?: boolean;
  log_level: LogLevel;
}

export interface Profile {
  enabled: boolean;
  routing: Routing;
  selected: string | null;
  subscriptions: Subscription[];
  local_nodes: ProxyNode[];
  /** configs[0] is the built-in default. */
  configs: Config[];
  active_config: string;
  group_selections: Record<string, Record<string, string>>;
  settings: ProxySettings;
}

export interface GroupNode {
  name: string;
  delay_ms: number | null;
  alive: boolean;
}

export interface GroupStatus {
  name: string;
  type: GroupType;
  selected: string;
  nodes: GroupNode[];
}

/** The engine's health watcher. */
export interface Health {
  online: boolean;
  node_ok: boolean;
  recovering?: boolean;
  pool_saturated?: boolean;
  stream_blocked?: number;
  delay_ms?: number;
  /** Unix ms. */
  since: number;
  error?: string;
}

export interface IPScore {
  score: number | null;
  label: string;
}

/** Live exit measurement from `f50.proxy egress` (One Node `/v1/egress-ip?view=profile&quality=1`). */
export interface EgressProfile {
  ip: string;
  version: number;
  location?: {
    country_code?: string;
    country?: string;
    region?: string;
    city?: string;
  };
  network?: {
    asn?: number | null;
    organization?: string;
    isp?: string;
    type?: "residential" | "datacenter" | "education" | "public" | "unknown";
    native?: boolean | null;
  };
  purity?: number | null;
  risk?: IPScore | null;
  reputation?: IPScore | null;
  flags?: Partial<
    Record<"vpn" | "proxy" | "tor" | "abuse", boolean | null>
  > | null;
  checked_at: string;
}

export interface GatewayStats {
  queue_drops: number | null;
  budget_drops: number | null;
  flow_drops: number | null;
  youtube_tcp: boolean | null;
  quic_blocks: number | null;
}

export interface ProxyStatus {
  gateway?: GatewayStats | null;
  enabled: boolean;
  state: ProxyState;
  error: string | null;
  routing: Routing;
  config: string;
  node: { id: string; name: string } | null;
  /** Unix seconds. */
  since: number | null;
  /** Bytes since the start. */
  up: number;
  down: number;
  mem: number;
  engine: string | null;
  intercept_router: boolean;
  fail_closed?: boolean;
  blocked?: boolean;
  groups: GroupStatus[];
  health: Health | null;
}

export interface Conn {
  error?: string;
  failure_stage?: string;
  node?: string;
  dial_phase?: string;
  node_syn_retry_peak?: number;
  onlink_carrier?: "cold" | "standby" | "reuse" | "quic";
  onlink_quic_fallback?: boolean;
  quic_rejected?: boolean;
  rule?: string;
  id: number;
  /** Unix ms. */
  start: number;
  /** Unix ms, 0 while open. */
  end: number;
  network: string;
  host: string;
  ip?: string;
  port: number;
  protocol?: string;
  inbound: string;
  /** proxy | direct | block | node:<name>. */
  outbound: string;
  group?: string;
  up: number;
  down: number;
  /** The LAN client (or the router itself). */
  source: string;
}

export interface Connections {
  epoch: string;
  active: Conn[];
  closed: Conn[];
}

export interface LogLine {
  seq: number;
  /** Unix ms. */
  time: number;
  /** ms since the current connection started. */
  run: number;
  level: LogLevel;
  text: string;
}

export interface LogPage {
  epoch: string;
  next: number;
  lines: LogLine[];
}

export interface SetArgs {
  enabled?: boolean;
  routing?: Routing;
  selected?: string;
  active_config?: string;
}

export interface SettingsArgs {
  youtube_tcp?: boolean;
  intercept_router?: boolean;
  /** Comma list, may be empty. */
  bypass_macs?: string;
  probe_url?: string;
  subscription_refresh_hours?: number;
  rule_sets_url?: string;
  auto_failover?: boolean;
  fail_closed?: boolean;
  log_level?: LogLevel;
}

export type ProbeMethod = "url" | "tcp" | "icmp";
