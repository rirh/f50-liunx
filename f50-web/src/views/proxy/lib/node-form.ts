import { t } from "@/i18n";

export type Protocol = "onlink" | "anytls" | "naive" | "hysteria2";
export type Security = "reality" | "tls";

export type NodeForm = {
  originalLink?: string;
  protocol: Protocol;
  name: string;
  server: string;
  port: string;
  sni: string;
  security: Security;
  publicKey: string;
  shortId: string;
  username: string;
  password: string;
  hopPorts: string;
};

export const PROTOCOLS: { value: Protocol; label: string }[] = [
  { value: "onlink", label: "OnLink" },
  { value: "anytls", label: "AnyTLS" },
  { value: "naive", label: "NaiveProxy" },
  { value: "hysteria2", label: "Hysteria2" },
];

export const emptyForm = (protocol: Protocol = "onlink"): NodeForm => ({
  protocol,
  name: "",
  server: "",
  port: protocol === "anytls" ? "8443" : "443",
  sni: "",
  security: protocol === "onlink" ? "reality" : "tls",
  publicKey: "",
  shortId: "",
  username: "",
  password: "",
  hopPorts: "",
});

export function missingFields(f: NodeForm): string[] {
  const missing: string[] = [];
  if (!f.server.trim()) missing.push(t("proxy.form.field.server"));
  const port = Number(f.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) missing.push(t("proxy.form.field.port"));
  if (f.protocol === "onlink") {
    if (!f.password) missing.push(t("proxy.form.field.password"));
    if (f.security === "reality" && !f.publicKey.trim()) missing.push(t("proxy.form.field.publicKey"));
  } else {
    if (f.protocol === "naive" && (!f.username || f.username.includes(":"))) missing.push(t("proxy.form.field.username"));
    if (!f.password)
    missing.push(t("proxy.form.field.password"));
  }
  return missing;
}

export function parseLink(link: string): NodeForm | null {
  try {
    const u = new URL(link);
    let protocol: Protocol;
    switch (u.protocol) {
      case "onlink:": protocol = "onlink"; break;
      case "naive+https:": protocol = "naive"; break;
      case "anytls:": protocol = "anytls"; break;
      case "hysteria2:":
      case "hy2:": protocol = "hysteria2"; break;
      default: return null;
    }
    if (!u.hostname || (u.pathname && u.pathname !== "/")) return null;
    if (protocol === "onlink" && (!u.username || u.password)) return null;
    if (protocol === "anytls" && u.password) return null;
    const f = emptyForm(protocol);
    f.originalLink = link;
    f.name = decodeURIComponent(u.hash.slice(1));
    f.server = u.hostname.replace(/^\[|\]$/g, "");
    f.port = u.port || (protocol === "hysteria2" || protocol === "naive" ? "443" : "");
    const q = u.searchParams;
    f.sni = q.get("sni") || "";
    if (protocol === "onlink") {
      f.password = decodeURIComponent(u.username);
      const security = q.get("security") || "reality";
      if (security !== "reality" && security !== "tls") return null;
      f.security = security;
      if (security === "tls") f.sni ||= q.get("peer") || q.get("host") || "";
      f.publicKey = q.get("pbk") || "";
      f.shortId = q.get("sid") || "";
    } else {
      if (protocol === "naive") {
        f.username = decodeURIComponent(u.username);
        f.password = decodeURIComponent(u.password);
        return f;
      }
      f.password = decodeURIComponent(u.username);
      if (protocol === "hysteria2") {
        if (u.password) f.password += ":" + decodeURIComponent(u.password);
        f.sni ||= q.get("peer") || "";
        f.hopPorts = q.get("mport") || "";
      }
    }
    return f;
  } catch {
    return null;
  }
}

export function buildLink(f: NodeForm, base = f.originalLink): string {
  const previous = base ? parseLink(base) : null;
  const q = base && previous?.protocol === f.protocol
    ? new URL(base).searchParams
    : new URLSearchParams();
  const set = (key: string, value: string) => {
    if (value.trim()) q.set(key, value.trim());
    else q.delete(key);
  };
  set("sni", f.sni);
  if (f.protocol === "onlink") {
    q.delete("reuse");
    q.delete("longFlow");
    if (previous && (previous.server !== f.server.trim() || Number(previous.port) !== Number(f.port) ||
        previous.security !== f.security || previous.sni !== f.sni.trim() ||
        previous.publicKey !== f.publicKey.trim() || previous.shortId !== f.shortId.trim())) {
      for (const key of ["warm", "bulkReuse"]) q.delete(key);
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
  } else if (f.protocol === "hysteria2") {
    q.delete("peer");
    set("mport", f.hopPorts);
  }
  const scheme = f.protocol === "naive" ? "naive+https" : f.protocol;
  const user = f.protocol === "naive" ? encodeURIComponent(f.username) + ":" : "";
  const login = user + encodeURIComponent(f.password) + "@";
  const host = f.server.trim().replace(/^\[|\]$/g, "");
  const address = host.includes(":") ? "[" + host + "]" : host;
  const query = q.toString();
  const name = f.name.trim();
  return `${scheme}://${login}${address}:${Number(f.port)}${query ? "?" + query : ""}${name ? "#" + encodeURIComponent(name) : ""}`;
}
