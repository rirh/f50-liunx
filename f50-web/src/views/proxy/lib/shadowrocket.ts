/** Shadowrocket presets and export, plus tools operating on normalized route documents. */
import type { RouteDoc, RouteGroup } from "./route-doc";
import {
  format as formatRulesText,
  formatShadowrocket,
  type RuleJSON,
} from "./rules-text";

export interface ShadowrocketPreset {
  id: string;
  url?: string;
  text?: string;
}

/** Built-in offline complete Claude ruleset + popular Shadowrocket remote list URLs. */
export const CLAUDE_SHADOWROCKET_LIST = `# Anthropic & Claude 完整分流规则（Shadowrocket .list）
# Web / App / API / MCP 核心域名
DOMAIN-SUFFIX,anthropic.com
DOMAIN-SUFFIX,claude.ai
DOMAIN-SUFFIX,claude.com
DOMAIN-SUFFIX,claudeusercontent.com
DOMAIN-SUFFIX,claudemcpcontent.com
DOMAIN-SUFFIX,claudemcpclient.com
DOMAIN-SUFFIX,clau.de
DOMAIN-SUFFIX,claude.dev
DOMAIN-SUFFIX,claude.app
DOMAIN-SUFFIX,claude.new
DOMAIN-SUFFIX,claude.site
DOMAIN-SUFFIX,claudeacademy.com
DOMAIN-SUFFIX,claudepages.dev
DOMAIN-SUFFIX,claudestudio.com
DOMAIN-SUFFIX,chatbotclaude.com
DOMAIN-SUFFIX,anthropic.team
DOMAIN-SUFFIX,ant.dev
DOMAIN-SUFFIX,antspace.dev
DOMAIN,servd-anthropic-website.b-cdn.net
# 登录人机校验与 Claude Code 遥测辅助域名（保证与当前会话同一出口）
DOMAIN-SUFFIX,statsig.com
DOMAIN-SUFFIX,statsigapi.net
DOMAIN,cdn.usefathom.com
DOMAIN,o1158394.ingest.us.sentry.io
DOMAIN,challenges.cloudflare.com
# Anthropic 官方 IPv4 / IPv6 网段
IP-CIDR,160.79.104.0/23,no-resolve
IP-CIDR6,2607:6bc0::/48,no-resolve`;

export const SHADOWROCKET_PRESETS: readonly ShadowrocketPreset[] = [
  { id: "claude-full", text: CLAUDE_SHADOWROCKET_LIST },
  {
    id: "claude-bm7",
    url: "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Shadowrocket/Claude/Claude.list",
  },
  {
    id: "openai-bm7",
    url: "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Shadowrocket/OpenAI/OpenAI.list",
  },
  {
    id: "gemini-bm7",
    url: "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Shadowrocket/Gemini/Gemini.list",
  },
];

// ---------------------------------------------------------------- export

function toSrOutbound(outbound: string): string {
  if (outbound === "direct") return "DIRECT";
  if (outbound === "proxy") return "PROXY";
  if (outbound === "block") return "REJECT";
  return outbound;
}

/** Exports a RouteDoc into Shadowrocket `.conf` format (`[General]`, `[Proxy Group]`, `[Rule]`). */
export function exportShadowrocketConf(
  doc: RouteDoc,
  options?: { name?: string; updateUrl?: string },
): string {
  const lines: string[] = [];
  if (options?.name) {
    lines.push(`# ${options.name}`);
  }
  lines.push("[General]");
  lines.push("bypass-system = true");
  lines.push("ipv6 = false");
  if (options?.updateUrl) {
    lines.push(`update-url = ${options.updateUrl}`);
  }

  if (doc.groups?.length) {
    lines.push("", "[Proxy Group]");
    for (const g of doc.groups) {
      const srType = g.type === "urltest" ? "url-test" : g.type;
      const parts = [srType, ...(g.nodes ?? []).map(toSrOutbound)];
      if (g.filter) parts.push(`policy-regex-filter=${g.filter}`);
      if (g.type !== "select" && g.interval) parts.push(`interval=${g.interval}`);
      lines.push(`${g.name} = ${parts.join(", ")}`);
    }
  }

  lines.push("", "[Rule]");
  if (doc.rules?.length) {
    const formatted = formatShadowrocket(doc.rules as RuleJSON[]);
    if (formatted) lines.push(formatted);
  }
  if (doc.apps?.length) {
    for (const app of doc.apps) {
      const formatted = formatRulesText([
        {
          rule: {
            ...(app.match as Record<string, unknown>),
            ...(app.outbound === "block"
              ? { action: "reject" }
              : { outbound: app.outbound }),
          },
          remark: app.app,
          enabled: true,
        },
      ]).trim();
      if (formatted) lines.push(formatted);
    }
  }
  lines.push(`FINAL,${toSrOutbound(doc.final ?? "proxy")}`);
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------- policy replace

export interface PolicyUsage {
  name: string;
  count: number;
  kind: "builtin" | "group" | "node" | "missing";
}

function ruleTargetName(rule: RuleJSON): string | null {
  if (rule.action === "reject") return "block";
  if (typeof rule.outbound === "string" && rule.outbound) return rule.outbound;
  return null;
}

/** Extracts every policy/outbound referenced by rules, apps, and final, with usage counts. */
export function extractPolicies(
  doc: RouteDoc,
  groupNames: string[],
  nodeNames: string[],
): PolicyUsage[] {
  const counts = new Map<string, number>();
  const bump = (name: string | null) => {
    if (!name) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const r of doc.rules ?? []) {
    if (r && typeof r === "object") bump(ruleTargetName(r as RuleJSON));
  }
  for (const a of doc.apps ?? []) {
    bump(a.outbound);
  }
  bump(doc.final ?? "proxy");

  const classify = (name: string): PolicyUsage["kind"] => {
    if (name === "proxy" || name === "direct" || name === "block")
      return "builtin";
    if (groupNames.includes(name)) return "group";
    if (nodeNames.includes(name)) return "node";
    return "missing";
  };

  const rank: Record<PolicyUsage["kind"], number> = {
    missing: 0,
    group: 1,
    node: 2,
    builtin: 3,
  };

  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count, kind: classify(name) }))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.count - a.count);
}

/** Batch-replaces every occurrence of outbound `from` with `to` across rules, apps, and final. */
export function replacePolicy(doc: RouteDoc, from: string, to: string): RouteDoc {
  if (!from || !to || from === to) return doc;
  const swapRule = (r: unknown): unknown => {
    if (!r || typeof r !== "object") return r;
    const rule = r as RuleJSON;
    if (ruleTargetName(rule) !== from) return r;
    const { action: _a, outbound: _o, ...rest } = rule;
    return to === "block"
      ? { ...rest, action: "reject" }
      : { ...rest, outbound: to };
  };
  return {
    ...doc,
    apps: doc.apps?.map((a) =>
      a.outbound === from ? { ...a, outbound: to } : a,
    ),
    rules: doc.rules?.map(swapRule),
    final: doc.final === from ? to : doc.final,
  };
}

// ---------------------------------------------------------------- local rule tester

export interface RuleTestResult {
  target: string;
  matched: boolean;
  source: "builtin" | "rule" | "app" | "final";
  label: string;
  outbound: string;
  group?: RouteGroup;
  rowIndex?: number;
}

const LOCAL_SUFFIXES = ["local", "lan", "localdomain", "home.arpa", "internal"];
const PRIVATE_CIDRS = [
  "10.0.0.0/8",
  "127.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
];

/** Representative domains for app packs so local rule testing works offline without downloaded geosite DBs. */
const GEOSITE_SAMPLE_DOMAINS: Record<string, string[]> = {
  "geosite-openai": ["openai.com", "chatgpt.com", "oaistatic.com", "sora.com"],
  "geosite-anthropic": [
    "anthropic.com",
    "claude.ai",
    "claude.com",
    "claudeusercontent.com",
  ],
  "geosite-google-gemini": [
    "gemini.google.com",
    "aistudio.google.com",
    "generativelanguage.googleapis.com",
  ],
  "geosite-netflix": ["netflix.com", "nflxvideo.net", "nflximg.net"],
  "geosite-youtube": ["youtube.com", "youtu.be", "googlevideo.com", "ytimg.com"],
  "geosite-disney": ["disneyplus.com", "disney-plus.net", "espn.com"],
  "geosite-spotify": ["spotify.com", "scdn.co"],
  "geosite-telegram": ["telegram.org", "t.me", "tdesktop.com", "telegra.ph"],
  "geosite-twitter": ["x.com", "twitter.com", "twimg.com", "t.co", "grok.com"],
  "geosite-apple": ["apple.com", "icloud.com", "mzstatic.com", "apple.co"],
  "geosite-microsoft": [
    "microsoft.com",
    "office.com",
    "office365.com",
    "live.com",
    "onedrive.com",
  ],
  "geosite-steam": [
    "steampowered.com",
    "steamcommunity.com",
    "steamstatic.com",
  ],
  "geosite-github": [
    "github.com",
    "githubusercontent.com",
    "githubassets.com",
    "github.io",
  ],
  "geosite-tiktok": ["tiktok.com", "tiktokcdn.com", "tiktokv.com"],
  "geosite-cn": [
    "baidu.com",
    "qq.com",
    "taobao.com",
    "jd.com",
    "163.com",
    "bilibili.com",
    "zhihu.com",
    "weibo.com",
    "douyin.com",
    "xiaohongshu.com",
    "gov.cn",
  ],
};

function parseIPv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function matchIPv4Cidr(ip: string, cidr: string): boolean {
  const [net, bitsRaw] = cidr.split("/");
  const ipNum = parseIPv4(ip);
  const netNum = parseIPv4(net);
  if (ipNum === null || netNum === null) return false;
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!Number.isFinite(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function matchCidr(ip: string, cidr: string): boolean {
  if (ip.includes(".")) return matchIPv4Cidr(ip, cidr);
  if (ip.includes(":") && cidr.includes(":")) {
    const prefix = cidr.split("/")[0].replace(/::.*$/, "").toLowerCase();
    return prefix ? ip.toLowerCase().startsWith(prefix) : false;
  }
  return false;
}

function normalizeTestTarget(raw: string): {
  host: string;
  port?: number;
  isIp: boolean;
} {
  let s = raw.trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
      const host = u.hostname.replace(/^\[|\]$/g, "");
      return {
        host: host.toLowerCase(),
        port,
        isIp: parseIPv4(host) !== null || host.includes(":"),
      };
    } catch {
      // fall through
    }
  }
  let port: number | undefined;
  const hostPort = /^([^:\s]+):(\d+)$/.exec(s);
  if (hostPort) {
    s = hostPort[1];
    port = Number(hostPort[2]);
  }
  s = s.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  return {
    host: s,
    port,
    isIp: parseIPv4(s) !== null || s.includes(":"),
  };
}

function matchDomainSuffix(host: string, suffix: string): boolean {
  const clean = suffix.toLowerCase();
  if (clean.startsWith(".")) {
    const bare = clean.slice(1);
    return host.endsWith(`.${bare}`);
  }
  return host === clean || host.endsWith(`.${clean}`);
}

function listStr(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : typeof v === "string"
      ? [v]
      : [];
}

function matchCondition(
  cond: Record<string, unknown>,
  target: { host: string; port?: number; isIp: boolean },
): boolean {
  let matched = false;
  if (cond.type === "logical") {
    const subs = Array.isArray(cond.rules) ? cond.rules : [];
    const results = subs.map((s) =>
      s && typeof s === "object"
        ? matchCondition(s as Record<string, unknown>, target)
        : false,
    );
    matched =
      cond.mode === "and"
        ? results.length > 0 && results.every(Boolean)
        : results.some(Boolean);
  } else {
    const checks: boolean[] = [];
    const domains = listStr(cond.domain);
    const suffixes = listStr(cond.domain_suffix);
    const keywords = listStr(cond.domain_keyword);
    const regexes = listStr(cond.domain_regex);
    const cidrs = listStr(cond.ip_cidr);
    const ruleSets = listStr(cond.rule_set);

    const hasAddr =
      domains.length ||
      suffixes.length ||
      keywords.length ||
      regexes.length ||
      cidrs.length ||
      ruleSets.length;

    if (hasAddr) {
      let addrOk = false;
      if (!target.isIp) {
        if (domains.some((d) => target.host === d.toLowerCase())) addrOk = true;
        if (suffixes.some((s) => matchDomainSuffix(target.host, s)))
          addrOk = true;
        if (keywords.some((k) => target.host.includes(k.toLowerCase())))
          addrOk = true;
        if (
          regexes.some((rx) => {
            try {
              return new RegExp(rx, "i").test(target.host);
            } catch {
              return false;
            }
          })
        ) {
          addrOk = true;
        }
        if (
          ruleSets.some((tag) => {
            const samples = GEOSITE_SAMPLE_DOMAINS[tag];
            return samples?.some((d) => matchDomainSuffix(target.host, d));
          })
        ) {
          addrOk = true;
        }
      } else {
        if (cidrs.some((c) => matchCidr(target.host, c))) addrOk = true;
      }
      checks.push(addrOk);
    }

    if (Array.isArray(cond.port) && target.port !== undefined) {
      checks.push(cond.port.includes(target.port));
    }
    if (Array.isArray(cond.port_range) && target.port !== undefined) {
      checks.push(
        (cond.port_range as string[]).some((r) => {
          const [a, b] = r.split(":").map(Number);
          return target.port! >= a && target.port! <= b;
        }),
      );
    }
    matched = checks.length > 0 && checks.every(Boolean);
  }

  return cond.invert === true ? !matched : matched;
}

function summarizeRule(rule: RuleJSON): string {
  const formatted = formatRulesText([{ rule, enabled: true }])
    .trim()
    .split("\n")[0];
  return formatted || JSON.stringify(rule);
}

/** Locally tests which rule / app / final outbound a domain, URL, or IP matches in `doc`. */
export function testRouteDoc(doc: RouteDoc, input: string): RuleTestResult {
  const target = normalizeTestTarget(input);
  const attachGroup = (outbound: string) =>
    doc.groups?.find((g) => g.name === outbound);

  if (
    !target.isIp &&
    (target.host === "localhost" ||
      LOCAL_SUFFIXES.some((s) => matchDomainSuffix(target.host, s)))
  ) {
    return {
      target: target.host,
      matched: true,
      source: "builtin",
      label: "本地域名直连",
      outbound: "direct",
    };
  }
  if (
    target.isIp &&
    (PRIVATE_CIDRS.some((c) => matchCidr(target.host, c)) ||
      target.host.toLowerCase().startsWith("fc") ||
      target.host.toLowerCase().startsWith("fd") ||
      target.host === "::1")
  ) {
    return {
      target: target.host,
      matched: true,
      source: "builtin",
      label: "局域网段直连",
      outbound: "direct",
    };
  }

  const rules = doc.rules ?? [];
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (!r || typeof r !== "object") continue;
    const rule = r as RuleJSON;
    if (matchCondition(rule, target)) {
      const outbound = ruleTargetName(rule) ?? "proxy";
      return {
        target: target.host,
        matched: true,
        source: "rule",
        label: summarizeRule(rule),
        outbound,
        group: attachGroup(outbound),
        rowIndex: i + 1,
      };
    }
  }

  const apps = doc.apps ?? [];
  for (let j = 0; j < apps.length; j++) {
    const app = apps[j];
    if (matchCondition(app.match as Record<string, unknown>, target)) {
      return {
        target: target.host,
        matched: true,
        source: "app",
        label: app.app,
        outbound: app.outbound,
        group: attachGroup(app.outbound),
        rowIndex: rules.length + j + 1,
      };
    }
  }

  const final = doc.final ?? "proxy";
  return {
    target: target.host,
    matched: false,
    source: "final",
    label: "FINAL",
    outbound: final,
    group: attachGroup(final),
  };
}
