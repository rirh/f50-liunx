import { t } from "@/i18n";

export type Protocol =
  | "onlink"
  | "vless"
  | "vmess"
  | "trojan"
  | "ss"
  | "hysteria2"
  | "hysteria"
  | "tuic"
  | "anytls"
  | "naive"
  | "shadowtls"
  | "wireguard"
  | "socks5"
  | "http"
  | "ssh";

export type Security = "reality" | "tls" | "none";

const ONLINK_WIRE = "3";

export type NodeForm = {
  originalLink?: string;
  protocol: Protocol;
  name: string;
  server: string;
  port: string;
  sni: string;
  quicPort: string;
  quicSni: string;
  security: Security;
  publicKey: string;
  shortId: string;
  username: string;
  password: string;
  method: string;
  transport: string;
  path: string;
  host: string;
  flow: string;
  hopPorts: string;
  address: string;
  version: string;
  hasPrivateKey?: boolean;
};

export const PROTOCOLS: { value: Protocol; label: string }[] = [
  { value: "onlink", label: "OnLink" },
  { value: "vless", label: "VLESS" },
  { value: "vmess", label: "VMess" },
  { value: "trojan", label: "Trojan" },
  { value: "ss", label: "Shadowsocks" },
  { value: "hysteria2", label: "Hysteria2" },
  { value: "hysteria", label: "Hysteria" },
  { value: "tuic", label: "TUIC" },
  { value: "anytls", label: "AnyTLS" },
  { value: "naive", label: "NaiveProxy" },
  { value: "shadowtls", label: "ShadowTLS" },
  { value: "wireguard", label: "WireGuard" },
  { value: "socks5", label: "SOCKS" },
  { value: "http", label: "HTTP / HTTPS" },
  { value: "ssh", label: "SSH" },
];

export const UDP_DIRECT_PROTOCOLS: ReadonlySet<Protocol> = new Set([
  "hysteria2",
  "hysteria",
  "tuic",
  "wireguard",
]);

export function hasTransportOrSecurityCard(protocol: Protocol): boolean {
  return (
    protocol === "onlink" ||
    protocol === "vless" ||
    protocol === "vmess" ||
    protocol === "trojan"
  );
}

export const SS_METHODS: { value: string; label: string }[] = [
  { value: "aes-256-gcm", label: "aes-256-gcm" },
  { value: "aes-128-gcm", label: "aes-128-gcm" },
  { value: "chacha20-ietf-poly1305", label: "chacha20-ietf-poly1305" },
  { value: "2022-blake3-aes-128-gcm", label: "2022-blake3-aes-128-gcm" },
  { value: "2022-blake3-aes-256-gcm", label: "2022-blake3-aes-256-gcm" },
  {
    value: "2022-blake3-chacha20-poly1305",
    label: "2022-blake3-chacha20-poly1305",
  },
  { value: "none", label: "none" },
  { value: "plain", label: "plain" },
];

export const VLESS_TRANSPORTS: { value: string; label: string }[] = [
  { value: "tcp", label: "TCP" },
  { value: "ws", label: "WebSocket (WS)" },
  { value: "grpc", label: "gRPC" },
  { value: "httpupgrade", label: "HTTPUpgrade" },
  { value: "xhttp", label: "XHTTP" },
  { value: "h2", label: "HTTP/2 (H2)" },
];

export const STREAM_TRANSPORTS: { value: string; label: string }[] = [
  { value: "tcp", label: "TCP" },
  { value: "ws", label: "WebSocket (WS)" },
  { value: "grpc", label: "gRPC" },
  { value: "httpupgrade", label: "HTTPUpgrade" },
  { value: "h2", label: "HTTP/2 (H2)" },
];

export const SHADOWTLS_VERSIONS: { value: string; label: string }[] = [
  { value: "3", label: "v3" },
  { value: "2", label: "v2" },
  { value: "1", label: "v1" },
];

export function defaultPort(protocol: Protocol): string {
  switch (protocol) {
    case "socks5":
      return "1080";
    case "http":
      return "8080";
    case "ss":
      return "8388";
    case "anytls":
      return "8443";
    case "wireguard":
      return "51820";
    case "ssh":
      return "22";
    default:
      return "443";
  }
}

export const emptyForm = (protocol: Protocol = "onlink"): NodeForm => ({
  protocol,
  name: "",
  server: "",
  port: defaultPort(protocol),
  sni: "",
  quicPort: "",
  quicSni: "",
  security:
    protocol === "onlink" || protocol === "vless"
      ? "reality"
      : protocol === "socks5" ||
          protocol === "ss" ||
          protocol === "wireguard" ||
          protocol === "ssh" ||
          protocol === "http"
        ? "none"
        : "tls",
  publicKey: "",
  shortId: "",
  username: "",
  password: "",
  method: protocol === "ss" ? "aes-256-gcm" : "",
  transport: "tcp",
  path: "",
  host: "",
  flow: "",
  hopPorts: "",
  address: protocol === "wireguard" ? "10.0.0.2/32" : "",
  version: protocol === "shadowtls" ? "3" : "",
});

function validQUICPort(value: string) {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535;
}

function validQUICName(host: string) {
  const labels = host.split(".");
  return (
    host.length <= 253 &&
    /[a-z]/.test(labels.at(-1) ?? "") &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    !labels.every((label) => /^(?:\d+|0x[0-9a-f]+)$/.test(label))
  );
}

export function missingFields(f: NodeForm): string[] {
  const missing: string[] = [];
  if (!f.server.trim()) missing.push(t("proxy.form.field.server"));
  const port = Number(f.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    missing.push(t("proxy.form.field.port"));
  }
  switch (f.protocol) {
    case "onlink":
      if (!f.password.trim()) missing.push(t("proxy.form.field.password"));
      if (f.quicPort || f.quicSni) {
        if (!validQUICPort(f.quicPort)) missing.push(t("proxy.form.field.quicPort"));
        if (!validQUICName(f.quicSni)) missing.push("QUIC SNI");
      }
      if (f.security === "reality" && !f.publicKey.trim()) {
        missing.push(t("proxy.form.field.publicKey"));
      }
      break;
    case "vless":
      if (!f.password.trim()) missing.push(t("proxy.form.field.uuid"));
      if (f.security === "reality" && !f.publicKey.trim()) {
        missing.push(t("proxy.form.field.publicKey"));
      }
      break;
    case "vmess":
      if (!f.password.trim()) missing.push(t("proxy.form.field.uuid"));
      break;
    case "trojan":
      if (!f.password) missing.push(t("proxy.form.field.password"));
      if (f.security === "reality" && !f.publicKey.trim()) {
        missing.push(t("proxy.form.field.publicKey"));
      }
      break;
    case "tuic":
      if (!f.username.trim()) missing.push(t("proxy.form.field.uuid"));
      break;
    case "ss":
      if (!f.method.trim()) missing.push(t("proxy.form.field.method"));
      if (f.method !== "none" && f.method !== "plain" && !f.password) {
        missing.push(t("proxy.form.field.password"));
      }
      break;
    case "shadowtls":
      if (f.version !== "1" && !f.password) {
        missing.push(t("proxy.form.field.password"));
      }
      break;
    case "wireguard":
      if (!f.password.trim()) missing.push(t("proxy.form.field.privateKey"));
      if (!f.publicKey.trim()) missing.push(t("proxy.form.field.peerPublicKey"));
      if (!f.address.trim()) missing.push(t("proxy.form.field.address"));
      break;
    case "socks5":
      if (f.password && !f.username) missing.push(t("proxy.form.field.username"));
      if (f.username && !f.password) missing.push(t("proxy.form.field.password"));
      break;
    case "http":
    case "hysteria":
      break;
    case "ssh":
      if (!f.username.trim()) missing.push(t("proxy.form.field.username"));
      if (!f.password && !f.hasPrivateKey) {
        missing.push(t("proxy.form.field.password"));
      }
      break;
    default:
      if (f.protocol === "naive" && (!f.username || f.username.includes(":"))) {
        missing.push(t("proxy.form.field.username"));
      }
      if (!f.password) missing.push(t("proxy.form.field.password"));
  }
  return missing;
}

function decodeBase64Safe(input: string): string | null {
  try {
    const clean = input.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function encodeBase64Utf8(input: string, urlSafe = false): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  return urlSafe
    ? b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    : b64;
}

function normalizeTransport(raw: string | null): string {
  switch ((raw || "").trim().toLowerCase()) {
    case "":
    case "raw":
    case "tcp":
      return "tcp";
    case "ws":
    case "websocket":
      return "ws";
    case "grpc":
      return "grpc";
    case "httpupgrade":
      return "httpupgrade";
    case "xhttp":
    case "splithttp":
      return "xhttp";
    case "h2":
    case "http":
      return "h2";
    default:
      return (raw || "tcp").trim().toLowerCase();
  }
}

export function parseLink(link: string): NodeForm | null {
  try {
    const trimmed = link.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("ss://")) {
      return parseShadowsocksForm(trimmed);
    }
    if (lower.startsWith("vmess://") && !trimmed.includes("@")) {
      return parseVMessJSONForm(trimmed);
    }
    const u = new URL(trimmed);
    let protocol: Protocol;
    switch (u.protocol) {
      case "onlink:":
        protocol = "onlink";
        break;
      case "naive+https:":
        protocol = "naive";
        break;
      case "anytls:":
        protocol = "anytls";
        break;
      case "socks:":
      case "socks4:":
      case "socks4a:":
      case "socks5:":
        protocol = "socks5";
        break;
      case "http:":
      case "https:":
        protocol = "http";
        break;
      case "vless:":
        protocol = "vless";
        break;
      case "vmess:":
        protocol = "vmess";
        break;
      case "trojan:":
        protocol = "trojan";
        break;
      case "hysteria:":
        protocol = "hysteria";
        break;
      case "hysteria2:":
      case "hy2:":
        protocol = "hysteria2";
        break;
      case "tuic:":
        protocol = "tuic";
        break;
      case "shadowtls:":
        protocol = "shadowtls";
        break;
      case "wireguard:":
      case "wg:":
        protocol = "wireguard";
        break;
      case "ssh:":
        protocol = "ssh";
        break;
      default:
        return null;
    }
    if (!u.hostname || (u.pathname && u.pathname !== "/")) return null;
    if (protocol === "onlink" && (!u.username || u.password)) return null;
    if (protocol === "anytls" && u.password) return null;
    const f = emptyForm(protocol);
    f.originalLink = trimmed;
    f.name = decodeURIComponent(u.hash.slice(1));
    f.server = u.hostname.replace(/^\[|\]$/g, "");
    f.port =
      u.port ||
      (u.protocol === "http:"
        ? "80"
        : u.protocol === "https:"
          ? "443"
          : defaultPort(protocol));
    const q = u.searchParams;
    f.sni = q.get("sni") || "";

    if (protocol === "vless") {
      if (u.password) return null;
      const sec = (q.get("security") || "none").toLowerCase();
      f.security = sec === "reality" || sec === "tls" ? sec : "none";
      f.password = decodeURIComponent(u.username);
      f.publicKey = q.get("pbk") || "";
      f.shortId = q.get("sid") || "";
      f.transport = normalizeTransport(q.get("type"));
      f.path =
        f.transport === "grpc"
          ? q.get("serviceName") || q.get("path") || ""
          : q.get("path") || q.get("serviceName") || "";
      f.host = q.get("host") || "";
      f.flow = q.get("flow") || "";
    } else if (protocol === "vmess") {
      f.password = decodeURIComponent(u.username);
      f.security = q.get("security")?.toLowerCase() === "tls" ? "tls" : "none";
      f.transport = normalizeTransport(q.get("type"));
      f.path =
        f.transport === "grpc"
          ? q.get("serviceName") || q.get("path") || ""
          : q.get("path") || q.get("serviceName") || "";
      f.host = q.get("host") || "";
    } else if (protocol === "trojan") {
      const sec = (q.get("security") || "tls").toLowerCase();
      f.security = sec === "reality" || sec === "none" ? sec : "tls";
      f.password =
        decodeURIComponent(u.username) +
        (u.password ? ":" + decodeURIComponent(u.password) : "");
      f.sni ||= q.get("peer") || "";
      f.publicKey = q.get("pbk") || "";
      f.shortId = q.get("sid") || "";
      f.transport = normalizeTransport(q.get("type"));
      f.path =
        f.transport === "grpc"
          ? q.get("serviceName") || q.get("path") || ""
          : q.get("path") || q.get("serviceName") || "";
      f.host = q.get("host") || "";
    } else if (protocol === "onlink") {
      if (q.getAll("wire").length !== 1 || q.get("wire") !== ONLINK_WIRE) return null;
      if (q.has("quicPort") || q.has("quicSni")) {
        if (q.getAll("quicPort").length !== 1 || q.getAll("quicSni").length !== 1) return null;
        f.quicPort = q.get("quicPort") ?? "";
        f.quicSni = q.get("quicSni") ?? "";
        if (!validQUICPort(f.quicPort) || !validQUICName(f.quicSni)) return null;
      }
      f.password = decodeURIComponent(u.username);
      const security = q.get("security") || "reality";
      if (security !== "reality" && security !== "tls") return null;
      f.security = security;
      if (security === "tls") f.sni ||= q.get("peer") || q.get("host") || "";
      f.publicKey = q.get("pbk") || "";
      f.shortId = q.get("sid") || "";
    } else if (protocol === "http") {
      f.security = u.protocol === "https:" ? "tls" : "none";
      f.username = decodeURIComponent(u.username);
      f.password = decodeURIComponent(u.password);
    } else if (protocol === "socks5") {
      let user = decodeURIComponent(u.username);
      let pass = decodeURIComponent(u.password);
      // v2rayN style: socks://<base64(user:pass)>@host:port
      if (u.protocol === "socks:" && user && !pass) {
        const dec = decodeBase64Safe(user);
        if (dec && dec.includes(":")) {
          const i = dec.indexOf(":");
          user = dec.slice(0, i);
          pass = dec.slice(i + 1);
        }
      }
      f.username = user;
      f.password = pass;
    } else if (protocol === "naive" || protocol === "tuic") {
      f.username = decodeURIComponent(u.username);
      f.password = decodeURIComponent(u.password);
    } else if (protocol === "ssh") {
      f.username = decodeURIComponent(u.username);
      f.password = decodeURIComponent(u.password);
      f.hasPrivateKey = Boolean(q.get("private_key"));
    } else if (protocol === "shadowtls") {
      const ver = q.get("version") || q.get("v") || "3";
      f.version = ver === "1" || ver === "2" || ver === "3" ? ver : "3";
      f.password =
        decodeURIComponent(u.username) +
        (u.password ? ":" + decodeURIComponent(u.password) : "");
    } else if (protocol === "wireguard") {
      f.password = decodeURIComponent(u.username);
      f.publicKey = q.get("publickey") || q.get("public_key") || "";
      f.address = q.get("address") || q.get("ip") || "";
    } else if (protocol === "hysteria") {
      f.password = q.get("auth") || "";
      f.sni ||= q.get("peer") || "";
    } else {
      f.password = decodeURIComponent(u.username);
      if (u.password) f.password += ":" + decodeURIComponent(u.password);
      if (protocol === "hysteria2") {
        f.sni ||= q.get("peer") || "";
        f.hopPorts = q.get("mport") || "";
      }
    }
    return f;
  } catch {
    return null;
  }
}

function parseShadowsocksForm(raw: string): NodeForm | null {
  let rest = raw.slice(5);
  let name = "";
  const hashIdx = rest.indexOf("#");
  if (hashIdx >= 0) {
    name = decodeURIComponent(rest.slice(hashIdx + 1));
    rest = rest.slice(0, hashIdx);
  }
  const qIdx = rest.indexOf("?");
  if (qIdx >= 0) rest = rest.slice(0, qIdx);
  if (!rest.includes("@")) {
    const dec = decodeBase64Safe(rest.replace(/\/$/, ""));
    if (!dec || !dec.includes("@")) return null;
    rest = dec;
  }
  const atIdx = rest.lastIndexOf("@");
  const userInfo = rest.slice(0, atIdx);
  const hostPort = rest.slice(atIdx + 1).replace(/\/$/, "");
  const u = new URL("http://" + hostPort);
  if (!u.hostname || !u.port) return null;
  let method = "";
  let password = "";
  if (userInfo.includes(":")) {
    const i = userInfo.indexOf(":");
    method = userInfo.slice(0, i);
    password = decodeURIComponent(userInfo.slice(i + 1));
  } else {
    const dec = decodeBase64Safe(userInfo);
    if (!dec || !dec.includes(":")) return null;
    const i = dec.indexOf(":");
    method = dec.slice(0, i);
    password = dec.slice(i + 1);
  }
  const normalizedMethod = method.trim().toLowerCase();
  const f = emptyForm("ss");
  f.originalLink = raw;
  f.name = name;
  f.server = u.hostname.replace(/^\[|\]$/g, "");
  f.port = u.port;
  f.method =
    normalizedMethod === "chacha20-poly1305"
      ? "chacha20-ietf-poly1305"
      : normalizedMethod;
  f.password = password;
  return f;
}

function parseVMessJSONForm(raw: string): NodeForm | null {
  const dec = decodeBase64Safe(raw.slice(8));
  if (!dec) return null;
  const j = JSON.parse(dec) as Record<string, unknown>;
  const server = String(j.add || "").trim();
  const port = String(j.port || "").trim();
  if (!server || !port) return null;
  const f = emptyForm("vmess");
  f.originalLink = raw;
  f.name = String(j.ps || "");
  f.server = server;
  f.port = port;
  f.password = String(j.id || "");
  f.security = String(j.tls || "").toLowerCase() === "tls" ? "tls" : "none";
  f.sni = String(j.sni || "");
  f.transport = normalizeTransport(String(j.net || "tcp"));
  f.host = String(j.host || "");
  f.path = String(j.path || "");
  return f;
}

export function buildLink(f: NodeForm, base = f.originalLink): string {
  const host = f.server.trim().replace(/^\[|\]$/g, "");
  const address = host.includes(":") ? "[" + host + "]" : host;
  const name = f.name.trim();
  const frag = name ? "#" + encodeURIComponent(name) : "";

  if (f.protocol === "ss") {
    const userinfo = encodeBase64Utf8(`${f.method.trim()}:${f.password}`, true);
    return `ss://${userinfo}@${address}:${Number(f.port)}${frag}`;
  }

  if (f.protocol === "vmess") {
    let baseObj: Record<string, unknown> = {};
    if (base && base.toLowerCase().startsWith("vmess://") && !base.includes("@")) {
      const dec = decodeBase64Safe(base.slice(8));
      if (dec) {
        try {
          const parsed = JSON.parse(dec) as Record<string, unknown>;
          if (parsed && typeof parsed === "object") baseObj = parsed;
        } catch {
          // ignore invalid base JSON
        }
      }
    }
    const payload: Record<string, unknown> = {
      ...baseObj,
      v: "2",
      ps: name,
      add: host,
      port: Number(f.port),
      id: f.password.trim(),
      aid: baseObj.aid ?? 0,
      scy: baseObj.scy ?? "auto",
      net: f.transport || "tcp",
      type: baseObj.type ?? "none",
      host: f.transport === "tcp" ? "" : f.host.trim(),
      path: f.transport === "tcp" ? "" : f.path.trim(),
      tls: f.security === "tls" ? "tls" : "",
      sni: f.security === "tls" ? f.sni.trim() : "",
    };
    return `vmess://${encodeBase64Utf8(JSON.stringify(payload))}`;
  }

  const previous = base ? parseLink(base) : null;
  let q = new URLSearchParams();
  let baseScheme: string | null = null;
  if (
    base &&
    previous?.protocol === f.protocol &&
    !base.toLowerCase().startsWith("ss://") &&
    !base.toLowerCase().startsWith("vmess://")
  ) {
    try {
      const parsedBase = new URL(base);
      q = parsedBase.searchParams;
      baseScheme = parsedBase.protocol.slice(0, -1);
    } catch {
      q = new URLSearchParams();
    }
  }
  const set = (key: string, value: string) => {
    if (value.trim()) q.set(key, value.trim());
    else q.delete(key);
  };
  if (
    !["socks5", "wireguard", "ssh"].includes(f.protocol) &&
    !(f.protocol === "http" && f.security !== "tls")
  ) {
    set("sni", f.sni);
  } else {
    q.delete("sni");
  }

  if (f.protocol === "onlink") {
    q.set("wire", ONLINK_WIRE);
    set("quicPort", f.quicPort);
    set("quicSni", f.quicSni);
    q.delete("reuse");
    q.delete("longFlow");
    if (
      previous &&
      (previous.server !== f.server.trim() ||
        Number(previous.port) !== Number(f.port) ||
        previous.security !== f.security ||
        previous.sni !== f.sni.trim() ||
        previous.publicKey !== f.publicKey.trim() ||
        previous.shortId !== f.shortId.trim())
    ) {
      q.delete("warm");
      q.delete("bulkReuse");
    }
    q.set("security", f.security);
    if (!q.has("type")) q.set("type", "tcp");
    if (!q.has("fp")) q.set("fp", "chrome");
    q.delete("peer");
    q.delete("host");
    set("pbk", f.security === "reality" ? f.publicKey : "");
    set("sid", f.security === "reality" ? f.shortId : "");
    if (previous?.security === "reality" && f.security === "tls") {
      q.delete("pqv");
      q.delete("spx");
    }
  } else if (f.protocol === "vless") {
    q.set("security", f.security);
    set("type", f.transport === "tcp" ? "" : f.transport);
    set("host", f.transport === "tcp" ? "" : f.host);
    if (f.transport === "grpc") {
      set("serviceName", f.path);
      q.delete("path");
    } else {
      set("path", f.transport === "tcp" ? "" : f.path);
      q.delete("serviceName");
    }
    set("flow", f.transport === "tcp" ? f.flow : "");
    set("pbk", f.security === "reality" ? f.publicKey : "");
    set("sid", f.security === "reality" ? f.shortId : "");
    if (f.security !== "reality") {
      q.delete("pqv");
      q.delete("spx");
    }
  } else if (f.protocol === "trojan") {
    if (f.security !== "tls") q.set("security", f.security);
    else q.delete("security");
    q.delete("peer");
    set("type", f.transport === "tcp" ? "" : f.transport);
    set("host", f.transport === "tcp" ? "" : f.host);
    if (f.transport === "grpc") {
      set("serviceName", f.path);
      q.delete("path");
    } else {
      set("path", f.transport === "tcp" ? "" : f.path);
      q.delete("serviceName");
    }
    set("pbk", f.security === "reality" ? f.publicKey : "");
    set("sid", f.security === "reality" ? f.shortId : "");
    if (f.security !== "reality") {
      q.delete("pqv");
      q.delete("spx");
    }
  } else if (f.protocol === "hysteria2") {
    q.delete("peer");
    set("mport", f.hopPorts);
  } else if (f.protocol === "hysteria") {
    q.delete("peer");
    set("auth", f.password);
  } else if (f.protocol === "shadowtls") {
    q.delete("v");
    set("version", f.version || "3");
  } else if (f.protocol === "wireguard") {
    q.delete("public_key");
    q.delete("ip");
    set("publickey", f.publicKey);
    set("address", f.address);
  }

  const scheme =
    f.protocol === "naive"
      ? "naive+https"
      : f.protocol === "http"
        ? f.security === "tls"
          ? "https"
          : "http"
        : f.protocol === "socks5" &&
            (baseScheme === "socks4" || baseScheme === "socks4a")
          ? baseScheme
          : f.protocol;

  let login = "";
  if (f.protocol === "naive" || f.protocol === "tuic" || f.protocol === "ssh") {
    login = f.password
      ? `${encodeURIComponent(f.username)}:${encodeURIComponent(f.password)}@`
      : `${encodeURIComponent(f.username)}@`;
  } else if (f.protocol === "socks5" || f.protocol === "http") {
    if (f.username) {
      login = f.password
        ? `${encodeURIComponent(f.username)}:${encodeURIComponent(f.password)}@`
        : `${encodeURIComponent(f.username)}@`;
    }
  } else if (f.protocol === "shadowtls") {
    if (f.password) login = `${encodeURIComponent(f.password)}@`;
  } else if (f.protocol !== "hysteria") {
    login = `${encodeURIComponent(f.password)}@`;
  }
  const query = q.toString();
  return `${scheme}://${login}${address}:${Number(f.port)}${query ? "?" + query : ""}${frag}`;
}
