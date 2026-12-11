import {
  APP_PACKS,
  appName,
  type AppPack,
  type AppPackId,
} from "../lib/app-packs";
import type { RouteApp, RouteDoc } from "../lib/route-doc";
import { format as formatText, type RuleJSON } from "../lib/rules-text";

export const EDITABLE_KINDS = [
  "domain_suffix",
  "domain",
  "domain_keyword",
  "domain_regex",
  "ip_cidr",
  "geosite",
  "geoip",
  "port",
  "network",
] as const;

export type EditableKind = (typeof EDITABLE_KINDS)[number];

export const PLACEHOLDER_BY_KIND: Record<EditableKind, string> = {
  domain_suffix: "example.com",
  domain: "api.example.com",
  domain_keyword: "google",
  domain_regex: "^cdn\\..*",
  ip_cidr: "192.0.2.0/24",
  geosite: "openai",
  geoip: "CN",
  port: "443",
  network: "udp",
};

const BADGE_BY_KIND: Record<EditableKind, string> = {
  domain_suffix: "DOMAIN-SUFFIX",
  domain: "DOMAIN",
  domain_keyword: "DOMAIN-KEYWORD",
  domain_regex: "DOMAIN-REGEX",
  ip_cidr: "IP-CIDR",
  geosite: "GEOSITE",
  geoip: "GEOIP",
  port: "DST-PORT",
  network: "NETWORK",
};

export interface InspectedRule {
  editable: boolean;
  kind?: EditableKind;
  badge: string;
  displayValue: string;
  outbound: string;
  appPack?: AppPack;
}

function asStringArray(v: unknown): string[] | null {
  if (typeof v === "string") return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
    return v;
  }
  return null;
}

function sameStringSet(a: string[], b: string[]): boolean {
  const sa = new Set(a.map((x) => x.trim().toLowerCase()));
  const sb = new Set(b.map((x) => x.trim().toLowerCase()));
  if (sa.size !== sb.size) return false;
  for (const x of sa) {
    if (!sb.has(x)) return false;
  }
  return true;
}

export function ruleOutbound(rule: RuleJSON): string {
  if (rule.action === "reject") return "block";
  return typeof rule.outbound === "string" && rule.outbound
    ? rule.outbound
    : "proxy";
}

export function appToRule(app: RouteApp): RuleJSON {
  return {
    ...(structuredClone(app.match) as Record<string, unknown>),
    ...(app.outbound === "block"
      ? { action: "reject" }
      : { outbound: app.outbound }),
  };
}

/** Single ordered rule list matching engine evaluation order (`rules` first, then legacy `apps`). */
export function effectiveRules(doc: RouteDoc): unknown[] {
  return [...(doc.rules ?? []), ...(doc.apps ?? []).map(appToRule)];
}

export function buildAppPackRule(pack: AppPack, outbound: string): RuleJSON {
  return {
    ...(structuredClone(pack.match) as Record<string, unknown>),
    ...(outbound === "block" ? { action: "reject" } : { outbound }),
  };
}

/** Recognizes whether a rule corresponds to a catalog AppPack (strict rule_set + optional ip_cidr only). */
export function matchAppPack(raw: unknown): AppPack | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rule = raw as RuleJSON;
  if (rule.invert) return null;
  if (
    typeof rule.type === "string" &&
    rule.type !== "" &&
    rule.type !== "default"
  ) {
    return null;
  }
  const keys = Object.keys(rule).filter(
    (k) => k !== "outbound" && k !== "action" && k !== "invert" && k !== "type",
  );
  if (
    !keys.includes("rule_set") ||
    keys.some((k) => k !== "rule_set" && k !== "ip_cidr")
  ) {
    return null;
  }
  const sets = asStringArray(rule.rule_set);
  if (!sets || sets.length === 0) return null;
  const cidrs =
    rule.ip_cidr !== undefined ? asStringArray(rule.ip_cidr) : undefined;
  if (rule.ip_cidr !== undefined && (!cidrs || cidrs.length === 0)) return null;

  for (const pack of APP_PACKS) {
    if (!pack.match.rule_set || !sameStringSet(sets, pack.match.rule_set)) {
      continue;
    }
    if (cidrs) {
      if (!pack.match.ip_cidr || !sameStringSet(cidrs, pack.match.ip_cidr)) {
        continue;
      }
    }
    return pack;
  }
  return null;
}

/** Reads active AppPack states in priority order (first matching rule wins). */
export function readAppPackStates(rules: unknown[]): Map<AppPackId, string> {
  const states = new Map<AppPackId, string>();
  for (const raw of rules) {
    const pack = matchAppPack(raw);
    if (!pack || states.has(pack.id)) continue;
    states.set(pack.id, ruleOutbound(raw as RuleJSON));
  }
  return states;
}

/** Syncs AppPack toggles/outbounds directly onto the unified rule list, deduplicating shadowed duplicates. */
export function applyAppPackSelections(
  rules: unknown[],
  desired: Map<AppPackId, string>,
): unknown[] {
  const seenPacks = new Set<AppPackId>();
  const handled = new Set<AppPackId>();
  const kept: unknown[] = [];

  for (const raw of rules) {
    const pack = matchAppPack(raw);
    if (!pack) {
      kept.push(raw);
      continue;
    }
    if (seenPacks.has(pack.id)) {
      continue;
    }
    seenPacks.add(pack.id);
    const target = desired.get(pack.id);
    if (target === undefined) {
      continue;
    }
    handled.add(pack.id);
    kept.push(buildAppPackRule(pack, target));
  }

  const adsToInsert: unknown[] = [];
  const middleToInsert: unknown[] = [];
  const cnToInsert: unknown[] = [];

  for (const pack of APP_PACKS) {
    const target = desired.get(pack.id);
    if (target === undefined || handled.has(pack.id)) continue;
    const rule = buildAppPackRule(pack, target);
    if (pack.id === "ads") adsToInsert.push(rule);
    else if (pack.id === "cn") cnToInsert.push(rule);
    else middleToInsert.push(rule);
  }

  const result = [...adsToInsert, ...kept];
  if (middleToInsert.length > 0) {
    const hasLeadingAds = result.length > 0 && matchAppPack(result[0])?.id === "ads";
    result.splice(hasLeadingAds ? 1 : 0, 0, ...middleToInsert);
  }
  return [...result, ...cnToInsert];
}

function normalizeForKey(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeForKey);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v === undefined) continue;
      if (k === "invert" && v === false) continue;
      if (k === "type" && v === "default") continue;
      if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) {
        out[k] = [...v]
          .map((x) => (typeof x === "string" && k !== "domain_regex" ? x.toLowerCase() : x))
          .sort((a, b) => String(a).localeCompare(String(b)));
      } else {
        out[k] = normalizeForKey(v);
      }
    }
    return out;
  }
  return value;
}

function canonicalMatchKey(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const copy = { ...(raw as Record<string, unknown>) };
  delete copy.outbound;
  delete copy.action;
  if (Object.keys(copy).length === 0) return null;
  return JSON.stringify(normalizeForKey(copy));
}

/** Detects rules shadowed by an earlier rule (same AppPack or identical canonical match condition). */
export function findShadowedIndices(rules: unknown[]): Map<number, number> {
  const firstByPack = new Map<AppPackId, number>();
  const firstByKey = new Map<string, number>();
  const shadowed = new Map<number, number>();

  for (let i = 0; i < rules.length; i++) {
    const raw = rules[i];
    const pack = matchAppPack(raw);
    if (pack) {
      const earlier = firstByPack.get(pack.id);
      if (earlier !== undefined) {
        shadowed.set(i, earlier);
        continue;
      }
      firstByPack.set(pack.id, i);
    }
    const key = canonicalMatchKey(raw);
    if (key !== null) {
      const earlier = firstByKey.get(key);
      if (earlier !== undefined) {
        shadowed.set(i, earlier);
      } else {
        firstByKey.set(key, i);
      }
    }
  }
  return shadowed;
}

export function inspectRule(raw: unknown): InspectedRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      editable: false,
      badge: "RAW",
      displayValue: String(raw),
      outbound: "proxy",
    };
  }
  const rule = raw as RuleJSON;
  const outbound = ruleOutbound(rule);
  const pack = matchAppPack(rule) ?? undefined;
  const keys = Object.keys(rule).filter(
    (k) => k !== "outbound" && k !== "action" && k !== "invert",
  );

  if (!rule.invert && keys.length === 1) {
    const k = keys[0];
    if (
      k === "domain_suffix" ||
      k === "domain" ||
      k === "domain_keyword" ||
      k === "domain_regex" ||
      k === "ip_cidr" ||
      k === "network"
    ) {
      const vals = asStringArray(rule[k]);
      if (vals && vals.length > 0) {
        return {
          editable: true,
          kind: k,
          badge: BADGE_BY_KIND[k],
          displayValue: vals.join(", "),
          outbound,
          appPack: pack,
        };
      }
    }
    if (k === "port") {
      const rawPort = rule.port;
      const ports =
        typeof rawPort === "number"
          ? [String(rawPort)]
          : Array.isArray(rawPort) && rawPort.every((n) => typeof n === "number")
            ? rawPort.map(String)
            : null;
      if (ports && ports.length > 0) {
        return {
          editable: true,
          kind: "port",
          badge: BADGE_BY_KIND.port,
          displayValue: ports.join(", "),
          outbound,
        };
      }
    }
    if (k === "port_range") {
      const ranges = asStringArray(rule.port_range);
      if (ranges && ranges.length > 0) {
        return {
          editable: true,
          kind: "port",
          badge: BADGE_BY_KIND.port,
          displayValue: ranges.map((r) => r.replace(":", "-")).join(", "),
          outbound,
        };
      }
    }
    if (k === "rule_set") {
      const sets = asStringArray(rule.rule_set);
      if (sets && sets.length > 0) {
        if (sets.every((s) => s.startsWith("geosite-"))) {
          return {
            editable: true,
            kind: "geosite",
            badge: BADGE_BY_KIND.geosite,
            displayValue: sets.map((s) => s.slice("geosite-".length)).join(", "),
            outbound,
            appPack: pack,
          };
        }
        if (sets.every((s) => s.startsWith("geoip-"))) {
          return {
            editable: true,
            kind: "geoip",
            badge: BADGE_BY_KIND.geoip,
            displayValue: sets.map((s) => s.slice("geoip-".length)).join(", "),
            outbound,
            appPack: pack,
          };
        }
      }
    }
  }

  if (pack) {
    const sets = pack.match.rule_set ?? [];
    const ipCount = pack.match.ip_cidr?.length ?? 0;
    const detail = ipCount
      ? `${sets.join(", ")} (+${ipCount} IP)`
      : sets.join(", ");
    return {
      editable: false,
      badge: "APP",
      displayValue: `${appName(pack)} · ${detail}`,
      outbound,
      appPack: pack,
    };
  }

  const matchOnly: RuleJSON = { ...rule };
  delete matchOnly.action;
  matchOnly.outbound = "__F50_OUT__";
  const formatted = formatText([{ rule: matchOnly, enabled: true }])
    .trim()
    .split("\n")
    .map((line) => line.replace(/,__F50_OUT__/g, ""))
    .join(" · ");

  return {
    editable: false,
    badge: Array.isArray(rule.rule_set) ? "RULE-SET" : "LOGIC",
    displayValue: formatted || JSON.stringify(rule),
    outbound,
  };
}

export function buildRuleFromKind(
  kind: EditableKind,
  rawVal: string,
  outbound: string,
): RuleJSON | null {
  const parts = rawVal
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const target: RuleJSON =
    outbound === "block" ? { action: "reject" } : { outbound };

  if (kind === "geosite") {
    return {
      rule_set: parts.map((v) =>
        v.toLowerCase().startsWith("geosite-")
          ? v.toLowerCase()
          : `geosite-${v.toLowerCase()}`,
      ),
      ...target,
    };
  }
  if (kind === "geoip") {
    return {
      rule_set: parts.map((v) =>
        v.toLowerCase().startsWith("geoip-")
          ? v.toLowerCase()
          : `geoip-${v.toLowerCase()}`,
      ),
      ...target,
    };
  }
  if (kind === "port") {
    if (parts.some((p) => p.includes("-") || p.includes(":"))) {
      const ranges = parts
        .map((p) => p.replace("-", ":"))
        .filter((p) => /^\d+:\d+$/.test(p));
      return ranges.length === parts.length
        ? { port_range: ranges, ...target }
        : null;
    }
    const nums = parts.map(Number);
    return nums.every((n) => Number.isInteger(n) && n >= 1 && n <= 65535)
      ? { port: nums, ...target }
      : null;
  }
  if (kind === "network") {
    const nets = parts.map((v) => v.toLowerCase());
    return nets.every((n) => n === "tcp" || n === "udp")
      ? { network: nets, ...target }
      : null;
  }
  return { [kind]: parts, ...target };
}

export function updateRuleOutbound(raw: unknown, outbound: string): RuleJSON {
  const base =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? { ...(raw as RuleJSON) }
      : {};
  delete base.outbound;
  delete base.action;
  if (outbound === "block") {
    base.action = "reject";
  } else {
    base.outbound = outbound;
  }
  return base;
}

export function ruleBadgeTone(badge: string): string {
  switch (badge) {
    case "APP":
      return "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/20";
    case "DOMAIN":
    case "DOMAIN-SUFFIX":
    case "DOMAIN-KEYWORD":
    case "DOMAIN-REGEX":
      return "bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/20";
    case "IP-CIDR":
    case "GEOIP":
      return "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/20";
    case "GEOSITE":
    case "RULE-SET":
      return "bg-teal-500/12 text-teal-700 dark:text-teal-300 border-teal-500/20";
    case "DST-PORT":
    case "NETWORK":
      return "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/20";
    default:
      return "bg-muted text-muted-foreground border-border/60";
  }
}
