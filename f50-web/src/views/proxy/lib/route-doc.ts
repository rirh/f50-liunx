/** The single YAML routing document shared by the editor, f50d and the engine. */
import { t } from "@/i18n";
import {
  Document,
  isMap,
  isNode,
  isScalar,
  LineCounter,
  parseDocument,
  visit,
} from "yaml";
import type { AppMatch } from "./app-packs";
import type { GroupType } from "../types";

export type { GroupType };

export type RouteGroup = {
  name: string;
  type: GroupType;
  /** Node names, in order. */
  nodes?: string[];
  /** Go RE2, matched against node names. */
  filter?: string;
  /** Seconds, urltest / fallback only. */
  interval?: number;
};

export type RouteApp = { app: string; outbound: string; match: AppMatch };

export type RouteDoc = {
  groups?: RouteGroup[];
  apps?: RouteApp[];
  rules?: unknown[];
  rule_set?: { tag: string; [key: string]: unknown }[];
  final?: string;
  rules_only?: boolean;
  import_warnings?: string[];
  [key: string]: unknown;
};

export const GROUP_TYPES: readonly GroupType[] = [
  "select",
  "urltest",
  "fallback",
];

export const groupTypeLabel = (type: string) =>
  type === "select" || type === "urltest" || type === "fallback"
    ? t(`proxy.groupType.${type}`)
    : type;
export const groupTypeHint = (type: GroupType) =>
  t(`proxy.groupType.${type}Hint`);

export const RESERVED_OUTBOUNDS = ["direct", "proxy", "block"];
export const DEFAULT_INTERVAL = 300;
export const MIN_INTERVAL = 60;

export type ParsedDoc =
  | { ok: true; doc: RouteDoc }
  | { ok: false; reason: string; line?: number };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const ROUTE_KEYS = [
  "groups", "apps", "rules", "rule_set", "final", "routing_preset",
  "local_dns", "hosts", "always_real_ip", "proxy_known_sites", "rules_only",
];

/** A projection for the controls. Only the engine's importer reads external formats. */
function readRoute(
  value: unknown,
  lineAt: (key: string, index?: number) => number,
): ParsedDoc {
  if (!isRecord(value) || !ROUTE_KEYS.some((key) => key in value))
    return { ok: false, reason: t("proxy.doc.notObject") };
  if ("route" in value || "shadowrocket" in value || "version" in value)
    return { ok: false, reason: t("proxy.doc.importFirst") };
  const doc: RouteDoc = value;
  if (doc.rules_only !== undefined && typeof doc.rules_only !== "boolean")
    return { ok: false, reason: t("proxy.doc.rulesOnly"), line: lineAt("rules_only") };
  if (
    doc.import_warnings !== undefined &&
    (!Array.isArray(doc.import_warnings) ||
      doc.import_warnings.some((warning) => typeof warning !== "string"))
  )
    return { ok: false, reason: t("proxy.doc.notArray", { key: "import_warnings" }) };
  for (const key of ["groups", "apps", "rules", "rule_set"] as const) {
    const items = doc[key];
    if (items === undefined) continue;
    if (!Array.isArray(items))
      return { ok: false, reason: t("proxy.doc.notArray", { key }), line: lineAt(key) };
    const index = items.findIndex((item) => {
      if (!isRecord(item)) return true;
      switch (key) {
        case "groups":
          return (
            typeof item.name !== "string" ||
            typeof item.type !== "string" ||
            (item.filter !== undefined && typeof item.filter !== "string") ||
            (item.nodes !== undefined &&
              (!Array.isArray(item.nodes) || item.nodes.some((n) => typeof n !== "string")))
          );
        case "apps":
          return typeof item.app !== "string" || typeof item.outbound !== "string" || !isRecord(item.match);
        case "rule_set":
          return typeof item.tag !== "string";
        case "rules":
          return (
            !Object.keys(item).length ||
            (item.outbound !== undefined && typeof item.outbound !== "string") ||
            (item.action !== undefined && typeof item.action !== "string")
          );
      }
    });
    if (index >= 0)
      return {
        ok: false,
        reason: t("proxy.doc.badItem", { key, n: index + 1 }),
        line: lineAt(key, index),
      };
  }
  if (doc.final !== undefined && typeof doc.final !== "string")
    return { ok: false, reason: t("proxy.doc.finalString"), line: lineAt("final") };
  return { ok: true, doc };
}

export function parseYamlDoc(text: string): ParsedDoc {
  if (!text.trim()) return { ok: false, reason: t("proxy.doc.notObject") };
  try {
    const lineCounter = new LineCounter();
    const source = parseDocument(text, { lineCounter, stringKeys: true });
    const error = source.errors[0] ?? source.warnings[0];
    if (error)
      return {
        ok: false,
        reason: error.message.split("\n")[0],
        line: lineCounter.linePos(error.pos[0]).line,
      };
    if (!isMap(source.contents) || source.contents.flow)
      return { ok: false, reason: t("proxy.doc.importFirst") };
    const value: unknown = source.toJS({
      maxAliasCount: 0,
      reviver: (_, item) => {
        if (typeof item === "number" && !Number.isFinite(item))
          throw new Error(t("proxy.doc.badNumber"));
        return item;
      },
    });
    return readRoute(value, (key, index) => {
      const path: (string | number)[] = [key];
      if (index !== undefined) path.push(index);
      const node = source.getIn(path, true);
      return isNode(node) && node.range ? lineCounter.linePos(node.range[0]).line : 1;
    });
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** Retain comments and formatting on untouched sections when a helper changes a field. */
export function formatDoc(doc: RouteDoc, previous?: string): string {
  const next = Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined));
  if (!Object.keys(next).length) next.rules = [];
  const yaml: Document = previous
    ? parseDocument(previous, { stringKeys: true })
    : new Document(next, { aliasDuplicateObjects: false });
  if (yaml.errors.length) throw yaml.errors[0];
  if (previous && isMap(yaml.contents)) {
    const root = yaml.contents;
    const before = root.toJSON() as Record<string, unknown>;
    for (const key of Object.keys(before))
      if (!Object.hasOwn(next, key)) root.delete(key);
    for (const [key, value] of Object.entries(next)) {
      if (JSON.stringify(before[key]) !== JSON.stringify(value))
        root.set(key, yaml.createNode(value, { aliasDuplicateObjects: false }));
    }
  }
  visit(yaml, {
    Seq(_, seq) {
      if (!seq.range && seq.items.length <= 4 && seq.items.every(isScalar))
        seq.flow = true;
    },
  });
  return yaml.toString({ indent: 2, lineWidth: 0, flowCollectionPadding: false });
}

/**
 * RE2 in the engine; here the browser's RegExp with a leading (?i) as the i flag, enough to preview which nodes a
 * filter picks. Null when invalid.
 */
export function filterRegex(filter: string): RegExp | null {
  const insensitive = filter.startsWith("(?i)");
  try {
    return new RegExp(
      insensitive ? filter.slice(4) : filter,
      insensitive ? "i" : "",
    );
  } catch {
    return null;
  }
}

/** The group's members: when filter is set, explicit nodes -> filter matches -> built-in actions; otherwise nodes as listed. */
export function groupMembers(group: RouteGroup, nodeNames: string[]): string[] {
  const listed = group.nodes ?? [];
  if (!group.filter) {
    const out = listed.filter(
      (n) => nodeNames.includes(n) || RESERVED_OUTBOUNDS.includes(n),
    );
    return [...new Set(out)];
  }
  const explicit = listed.filter((n) => nodeNames.includes(n));
  const builtins = listed.filter((n) => RESERVED_OUTBOUNDS.includes(n));
  const re = filterRegex(group.filter);
  const matched = re ? nodeNames.filter((n) => re.test(n)) : [];
  return [...new Set([...explicit, ...matched, ...builtins])];
}

/** Why a group name can't be used, or null. */
export function groupNameProblem(
  name: string,
  others: string[],
  nodeNames: string[],
): string | null {
  const n = name.trim();
  if (!n) return t("proxy.doc.nameEmpty");
  if (RESERVED_OUTBOUNDS.includes(n))
    return t("proxy.doc.nameReserved", { name: n });
  if (others.includes(n)) return t("proxy.doc.nameTaken");
  if (nodeNames.includes(n)) return t("proxy.doc.nameNode");
  return null;
}

/** Points every outbound named from at to: apps, rules and final. */
export function renameOutbound(
  doc: RouteDoc,
  from: string,
  to: string,
): RouteDoc {
  const swap = (o: unknown) => (o === from ? to : o);
  return {
    ...doc,
    apps: doc.apps?.map((a) => ({
      ...a,
      outbound: swap(a.outbound) as string,
    })),
    rules: doc.rules?.map((r) =>
      r && typeof r === "object" && "outbound" in r
        ? { ...r, outbound: swap((r as { outbound: unknown }).outbound) }
        : r,
    ),
    final: doc.final === undefined ? undefined : (swap(doc.final) as string),
  };
}
