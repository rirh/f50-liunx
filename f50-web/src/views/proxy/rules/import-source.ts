import { t } from "@/i18n";
import { effectiveRules } from "./rule-row";
import { importConfig } from "../api";
import { parseYamlDoc, type RouteDoc } from "../lib/route-doc";
import type { RuleJSON } from "../lib/rules-text";

export const URL_RE = /^https?:\/\/\S+$/;

/** A single converted snapshot. The URL is only metadata for a later refresh. */
export interface RuleSource {
  yaml: string;
  doc: RouteDoc;
  updateUrl?: string;
  warnings: string[];
}

/** The gateway resolves URLs and runs the very same importer for all source text. */
export async function loadRuleSource(
  input: string,
  defaultOutbound = "proxy",
): Promise<RuleSource> {
  const raw = input.trim();
  if (!raw) throw new Error(t("proxy.rules.importDialog.empty"));
  const url = URL_RE.test(raw) ? raw : undefined;
  const { text } = await importConfig(
    url ? { url } : { text: input.replace(/\r\n?/g, "\n") },
    defaultOutbound,
  );
  const parsed = parseYamlDoc(text);
  if (!parsed.ok) throw new Error(parsed.reason);
  const { doc } = parsed;
  return {
    yaml: text,
    doc,
    updateUrl: url,
    warnings: doc.import_warnings ?? [],
  };
}

/** An explicit editor action, applied to converted rules regardless of source. */
function overrideTarget(raw: unknown, target: string): RuleJSON {
  const rule = raw as RuleJSON;
  const { action, outbound: _outbound, ...match } = rule;
  if (action && action !== "route" && action !== "reject") return rule;
  return target === "block"
    ? { ...match, action: "reject" }
    : { ...match, outbound: target };
}

function mergeDefinitions<T>(
  unchanged: T[] = [],
  incoming: T[],
  key: (item: T) => string,
): T[] {
  const items = new Map(unchanged.map((item) => [key(item), item] as const));
  for (const item of incoming) {
    const name = key(item);
    if (items.has(name) && JSON.stringify(items.get(name)) !== JSON.stringify(item))
      throw new Error(t("proxy.rules.importDialog.conflict", { name }));
    items.set(name, item);
  }
  return [...items.values()];
}

/** A rule import leaves the current config's FINAL, subscription and existing definitions in place. */
export function importIntoDoc(
  current: RouteDoc,
  incoming: RouteDoc,
  mode: "append" | "replace",
  override?: string,
): RouteDoc {
  const imported = effectiveRules(incoming);
  const rules = override ? imported.map((r) => overrideTarget(r, override)) : imported;
  if (!rules.length) throw new Error(t("proxy.rules.custom.sr.noRulesFound"));
  const next: RouteDoc = {
    ...current,
    apps: undefined,
    rules: mode === "append" ? [...effectiveRules(current), ...rules] : rules,
  };
  if (incoming.groups?.length)
    next.groups = mergeDefinitions(current.groups, incoming.groups, (g) => g.name);
  if (incoming.rule_set?.length)
    next.rule_set = mergeDefinitions(current.rule_set, incoming.rule_set, (s) => s.tag);
  return next;
}
