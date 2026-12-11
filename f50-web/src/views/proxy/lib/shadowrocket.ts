/**
 * Shadowrocket (.conf / .list / DOMAIN-SET) parser, converter, policy inspector, rule tester & exporter.
 * Keeps full compatibility with Clash-style `rules-text` and sing-box `RouteDoc` JSON.
 */
import {
  formatDoc,
  type GroupType,
  parseDoc,
  type RouteDoc,
  type RouteGroup,
} from "./route-doc";
import {
  format as formatRulesText,
  parse as parseRulesText,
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

export interface ShadowrocketRuleSetRef {
  url: string;
  outbound: string;
  kind: "rule-set" | "domain-set";
  line: number;
  /** Unmerged index in the parsed rules stream so remote expansion keeps exact order. */
  insertIndex: number;
}

export interface ShadowrocketSkippedLine {
  line: number;
  raw: string;
  reason: string;
}

export interface ShadowrocketParseResult {
  rules: RuleJSON[];
  groups: RouteGroup[];
  final?: string;
  updateUrl?: string;
  ruleSets: ShadowrocketRuleSetRef[];
  skipped: ShadowrocketSkippedLine[];
  /** Unmerged rules stream (used internally to splice remote RULE-SETs in exact order). */
  rawRules?: RuleJSON[];
}

export interface ShadowrocketParseOptions {
  /** Outbound used when a `.list` or `DOMAIN-SET` line omits a policy/outbound. Default `"proxy"`. */
  defaultOutbound?: string;
  /** Force every imported rule to use `defaultOutbound`. */
  overrideOutbound?: boolean;
  /** Parse mode: `"auto"` inspects section headers and line shape. */
  kind?: "auto" | "conf" | "list" | "domain-set";
}

const MODIFIERS = new Set([
  "no-resolve",
  "force-remote-dns",
  "pre-matching",
  "extended-matching",
  "dns-failed",
]);

const SECTION_RE = /^\[([^\]]+)\]$/;
const RULE_KEYWORDS_RE =
  /^(?:DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-REGEX|IP-CIDR|IP-CIDR6|GEOIP|GEOSITE|RULE-SET|DOMAIN-SET|DEST-PORT|DST-PORT|PROTOCOL|NETWORK|FINAL|MATCH|AND|OR|NOT)\s*,/i;

const MERGEABLE_ADDRESS_FIELDS = new Set([
  "domain",
  "domain_suffix",
  "domain_keyword",
  "domain_regex",
  "ip_cidr",
  "rule_set",
]);

function isModifier(token: string): boolean {
  const lower = token.trim().toLowerCase();
  return MODIFIERS.has(lower) || /^update-interval=\d+$/.test(lower);
}

function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

export function normalizeOutbound(raw: string): string {
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (upper === "DIRECT") return "direct";
  if (upper === "PROXY" || trimmed === "代理") return "proxy";
  if (
    upper === "REJECT" ||
    upper === "REJECT-DROP" ||
    upper === "REJECT-TINYGIF" ||
    upper === "REJECT-NO-DROP" ||
    upper === "REJECT-200" ||
    upper === "REJECT-IMG"
  ) {
    return "block";
  }
  return trimmed;
}

function targetFields(outbound: string): RuleJSON {
  return outbound === "block" ? { action: "reject" } : { outbound };
}

function stripInlineComment(raw: string): string {
  const idx = raw.search(/\s+(?:#|;|\/\/)/);
  return idx >= 0 ? raw.slice(0, idx).trim() : raw.trim();
}

/** Returns true when `text` looks like Shadowrocket `.conf`, `.list`, or `DOMAIN-SET` rules (not JSON). */
export function looksLikeShadowrocket(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    if (
      /^\[(?:General|Proxy|Proxy Group|Rule|Host|URL Rewrite|MITM)\]/im.test(
        trimmed,
      )
    ) {
      return true;
    }
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return false;
  }
  const lines = trimmed.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (
      !line ||
      line.startsWith("#") ||
      line.startsWith(";") ||
      line.startsWith("//")
    ) {
      continue;
    }
    if (
      /^\[(?:General|Proxy|Proxy Group|Rule|Host|URL Rewrite|MITM)\]$/i.test(
        line,
      ) ||
      RULE_KEYWORDS_RE.test(line)
    ) {
      return true;
    }
  }
  return false;
}

function parseProxyGroupLine(line: string): RouteGroup | null {
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const name = line.slice(0, eq).trim();
  if (!name) return null;
  const rhs = splitTop(line.slice(eq + 1));
  const rawType = (rhs[0] ?? "").toLowerCase();
  let type: GroupType;
  if (rawType === "select") type = "select";
  else if (rawType === "url-test" || rawType === "load-balance")
    type = "urltest";
  else if (rawType === "fallback") type = "fallback";
  else return null;

  const nodes: string[] = [];
  let filter: string | undefined;
  let interval: number | undefined;
  for (const token of rhs.slice(1)) {
    const kv = token.indexOf("=");
    if (kv > 0) {
      const k = token.slice(0, kv).trim().toLowerCase();
      const v = token.slice(kv + 1).trim();
      if ((k === "policy-regex-filter" || k === "filter") && v) filter = v;
      else if (k === "interval") {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 60) interval = Math.round(n);
      }
      continue;
    }
    const upper = token.toUpperCase();
    if (upper === "DIRECT") {
      nodes.push("direct");
      continue;
    }
    if (
      upper === "REJECT" ||
      upper === "REJECT-DROP" ||
      upper === "REJECT-TINYGIF" ||
      upper === "REJECT-NO-DROP"
    ) {
      nodes.push("block");
      continue;
    }
    if (upper === "PROXY") {
      nodes.push("proxy");
      continue;
    }
    if (token) nodes.push(token);
  }
  return {
    name,
    type,
    ...(nodes.length ? { nodes } : {}),
    ...(filter ? { filter } : {}),
    ...(interval ? { interval } : {}),
  };
}

function sameTarget(a: RuleJSON, b: RuleJSON): boolean {
  return a.action === b.action && a.outbound === b.outbound;
}

function isMergeableAddressRule(rule: RuleJSON): boolean {
  const keys = Object.keys(rule).filter(
    (k) => k !== "outbound" && k !== "action",
  );
  return (
    keys.length >= 1 &&
    keys.every(
      (k) => MERGEABLE_ADDRESS_FIELDS.has(k) && Array.isArray(rule[k]),
    )
  );
}

/** Merge consecutive address rules sharing the same outbound/action to keep configs compact. */
export function mergeCompatibleRules(rules: RuleJSON[]): RuleJSON[] {
  const out: RuleJSON[] = [];
  for (const rule of rules) {
    const prev = out.at(-1);
    if (
      prev &&
      isMergeableAddressRule(prev) &&
      isMergeableAddressRule(rule) &&
      sameTarget(prev, rule)
    ) {
      const merged: RuleJSON = { ...prev };
      for (const k of Object.keys(rule)) {
        if (k === "outbound" || k === "action") continue;
        const existing = (merged[k] as string[] | undefined) ?? [];
        const incoming = rule[k] as string[];
        merged[k] = [...new Set([...existing, ...incoming])];
      }
      out[out.length - 1] = merged;
    } else {
      out.push({ ...rule });
    }
  }
  return out;
}

/** Parses one line of a DOMAIN-SET / v2ray-rules-dat file (handles `full:`, `domain:`, `keyword:`, `regexp:`, `@attrs`). */
function parseDomainSetLine(line: string, outbound: string): RuleJSON | null {
  let clean = stripInlineComment(line);
  if (!clean) return null;
  // Strip Loyalsoldier / v2ray-rules-dat `@cn` or `:@cn` attribute tags and whitespace tokens.
  clean = clean.replace(/(?::?\s*@[A-Za-z0-9_-]+)+$/g, "").trim();
  if (!clean) return null;

  const target = targetFields(outbound);

  if (clean.startsWith("full:")) {
    const val = clean.slice(5).trim();
    return val ? { domain: [val], ...target } : null;
  }
  if (clean.startsWith("domain:")) {
    const val = clean.slice(7).trim();
    return val ? { domain_suffix: [val], ...target } : null;
  }
  if (clean.startsWith("keyword:")) {
    const val = clean.slice(8).trim();
    return val ? { domain_keyword: [val], ...target } : null;
  }
  if (clean.startsWith("regexp:")) {
    const val = clean.slice(7).trim();
    return val ? { domain_regex: [val], ...target } : null;
  }
  if (
    /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d+)?$/.test(clean) ||
    (clean.includes(":") && clean.includes("/"))
  ) {
    const cidr = clean.includes("/")
      ? clean
      : clean.includes(":")
        ? `${clean}/128`
        : `${clean}/32`;
    return { ip_cidr: [cidr], ...target };
  }
  if (clean.startsWith("+.")) {
    return { domain_suffix: [clean.slice(2)], ...target };
  }
  if (clean.startsWith(".")) {
    return { domain_suffix: [clean.slice(1)], ...target };
  }
  return { domain: [clean], ...target };
}

/** Parse Shadowrocket `.conf`, `.list`, or `DOMAIN-SET` text into One Node `RuleJSON[]` and optional groups/final/updateUrl. */
export function parseShadowrocket(
  text: string,
  options: ShadowrocketParseOptions = {},
): ShadowrocketParseResult {
  const defaultOutbound = normalizeOutbound(options.defaultOutbound ?? "proxy");
  const overrideOutbound = options.overrideOutbound ?? false;
  const kind = options.kind ?? "auto";

  const rawRules: RuleJSON[] = [];
  const groups: RouteGroup[] = [];
  const ruleSets: ShadowrocketRuleSetRef[] = [];
  const skipped: ShadowrocketSkippedLine[] = [];
  let final: string | undefined;
  let updateUrl: string | undefined;

  const hasRuleSection = /^\[Rule\]$/im.test(text);
  let section = hasRuleSection || kind === "conf" ? "" : "Rule";

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (
      !raw ||
      raw.startsWith("#") ||
      raw.startsWith(";") ||
      raw.startsWith("//")
    ) {
      continue;
    }
    const sec = SECTION_RE.exec(raw);
    if (sec) {
      section = sec[1].trim();
      continue;
    }

    if (section.toLowerCase() === "general") {
      const eq = raw.indexOf("=");
      if (eq > 0) {
        const k = raw.slice(0, eq).trim().toLowerCase();
        const v = raw.slice(eq + 1).trim();
        if (k === "update-url" && /^https?:\/\/\S+$/i.test(v)) {
          updateUrl = v;
        }
      }
      continue;
    }

    if (section.toLowerCase() === "proxy group") {
      const group = parseProxyGroupLine(raw);
      if (group) groups.push(group);
      continue;
    }

    if (section && section.toLowerCase() !== "rule") {
      continue;
    }

    const clean = stripInlineComment(raw);
    if (!clean) continue;

    if (
      kind === "domain-set" ||
      (!clean.includes(",") && !/^[A-Z-]+$/i.test(clean))
    ) {
      const dsRule = parseDomainSetLine(clean, defaultOutbound);
      if (dsRule) rawRules.push(dsRule);
      continue;
    }

    const parts = splitTop(clean);
    const type = (parts[0] ?? "").toUpperCase();
    if (!type) continue;

    if (type === "FINAL" || type === "MATCH") {
      const out = normalizeOutbound(parts[1] ?? defaultOutbound);
      if (out !== "block") {
        final = overrideOutbound ? defaultOutbound : out;
      }
      continue;
    }

    if (type === "RULE-SET" || type === "DOMAIN-SET") {
      const val = parts[1] ?? "";
      const rawOut =
        parts[2] && !isModifier(parts[2]) ? parts[2] : defaultOutbound;
      const outbound = overrideOutbound
        ? defaultOutbound
        : normalizeOutbound(rawOut);
      if (val.toUpperCase() === "LAN") {
        rawRules.push({
          ip_cidr: [
            "10.0.0.0/8",
            "127.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "fc00::/7",
          ],
          ...targetFields(outbound),
        });
      } else if (/^https?:\/\//i.test(val)) {
        ruleSets.push({
          url: val,
          outbound,
          kind: type === "DOMAIN-SET" ? "domain-set" : "rule-set",
          line: lineNo,
          insertIndex: rawRules.length,
        });
      } else {
        skipped.push({
          line: lineNo,
          raw,
          reason: `built-in rule-set (${val})`,
        });
      }
      continue;
    }

    const rest = parts.slice(2);
    const nonModifiers = rest.filter((p) => !isModifier(p));
    const chosenOutbound = overrideOutbound
      ? defaultOutbound
      : nonModifiers[0]
        ? normalizeOutbound(nonModifiers[0])
        : defaultOutbound;

    const normalizedLine = `${type},${parts[1] ?? ""},${chosenOutbound === "block" ? "REJECT" : chosenOutbound}`;
    const parsed = parseRulesText(normalizedLine, { allowFinal: false });
    if (parsed.errors.length === 0 && parsed.rules.length === 1) {
      rawRules.push(parsed.rules[0].rule);
    } else {
      skipped.push({
        line: lineNo,
        raw,
        reason: parsed.errors[0]?.message ?? `unsupported (${type})`,
      });
    }
  }

  return {
    rules: mergeCompatibleRules(rawRules),
    rawRules,
    groups,
    ...(final !== undefined ? { final } : {}),
    ...(updateUrl !== undefined ? { updateUrl } : {}),
    ruleSets,
    skipped,
  };
}

export interface ShadowrocketRemoteImportResult extends ShadowrocketParseResult {
  warnings: string[];
  remoteCount: number;
}

/**
 * Parses Shadowrocket `.conf` / `.list` text and fetches & expands referenced `RULE-SET` / `DOMAIN-SET` URLs
 * in their exact original rule positions (bounded by `maxRemote`, default 10).
 */
export async function importShadowrocketWithRemote(
  text: string,
  fetchText: (url: string) => Promise<string>,
  options: ShadowrocketParseOptions & { maxRemote?: number } = {},
): Promise<ShadowrocketRemoteImportResult> {
  const base = parseShadowrocket(text, options);
  const maxRemote = options.maxRemote ?? 10;
  const warnings: string[] = [];
  const rawBase = base.rawRules ?? base.rules;
  let remoteCount = 0;

  if (base.ruleSets.length > maxRemote) {
    warnings.push(
      `Found ${base.ruleSets.length} RULE-SET links; expanded first ${maxRemote}.`,
    );
  }

  // Group expanded remote rules by their original `insertIndex` in `rawBase` to preserve rule precedence.
  const expansions = new Map<number, RuleJSON[]>();
  for (const ref of base.ruleSets.slice(0, maxRemote)) {
    try {
      const body = await fetchText(ref.url);
      const sub = parseShadowrocket(body, {
        defaultOutbound: ref.outbound,
        overrideOutbound: true,
        kind: ref.kind === "domain-set" ? "domain-set" : "list",
      });
      const prev = expansions.get(ref.insertIndex) ?? [];
      expansions.set(ref.insertIndex, [...prev, ...(sub.rawRules ?? sub.rules)]);
      remoteCount += sub.rules.length;
      if (sub.skipped.length) {
        warnings.push(
          `${ref.url}: skipped ${sub.skipped.length} unsupported lines`,
        );
      }
    } catch (e) {
      warnings.push(
        `${ref.url}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  const ordered: RuleJSON[] = [];
  for (let i = 0; i <= rawBase.length; i++) {
    const inserted = expansions.get(i);
    if (inserted?.length) ordered.push(...inserted);
    if (i < rawBase.length) ordered.push(rawBase[i]);
  }

  return {
    rules: mergeCompatibleRules(ordered),
    groups: base.groups,
    ...(base.final !== undefined ? { final: base.final } : {}),
    ...(base.updateUrl !== undefined ? { updateUrl: base.updateUrl } : {}),
    ruleSets: base.ruleSets,
    skipped: base.skipped,
    warnings,
    remoteCount,
  };
}

/** Converts parsed Shadowrocket config output into a complete One Node `RouteDoc`. */
export function shadowrocketToRouteDoc(
  result: ShadowrocketParseResult,
): RouteDoc {
  return {
    ...(result.groups.length ? { groups: result.groups } : {}),
    ...(result.rules.length ? { rules: result.rules } : {}),
    final: result.final ?? "proxy",
  };
}

export interface ConvertedConfigResult {
  text: string;
  updateUrl?: string;
  converted?: {
    count: number;
    skipped: number;
    warnings: string[];
  };
}

/**
 * If fetched config text is Shadowrocket (.conf / .list) rather than RouteDoc/sing-box JSON,
 * parses and expands any remote RULE-SET references into formatted RouteDoc JSON.
 */
export async function convertRemoteConfigText(
  rawText: string,
  fetchText: (url: string) => Promise<string>,
): Promise<ConvertedConfigResult> {
  if (parseDoc(rawText).ok || !looksLikeShadowrocket(rawText)) {
    return { text: rawText };
  }
  const res = await importShadowrocketWithRemote(rawText, fetchText);
  return {
    text: formatDoc(shadowrocketToRouteDoc(res)),
    ...(res.updateUrl ? { updateUrl: res.updateUrl } : {}),
    converted: {
      count: res.rules.length,
      skipped: res.skipped.length,
      warnings: res.warnings,
    },
  };
}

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
    const formatted = formatRulesText(
      doc.rules.map((r) => ({ rule: r as RuleJSON, enabled: true })),
    ).trim();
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
