import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { CodeEditor } from "./code-editor";
import { OutboundSelect } from "./outbound-select";
import { groupMembers, type RouteGroup } from "../../lib/route-doc";
import { outboundLabel } from "../outbound";
import {
  buildRuleFromKind,
  EDITABLE_KINDS,
  type EditableKind,
  findShadowedIndices,
  inspectRule,
  PLACEHOLDER_BY_KIND,
  ruleBadgeTone,
  updateRuleOutbound,
} from "../rule-row";
import type { RulesText } from "../use-rules-text";

const INITIAL_LIMIT = 150;

const EXAMPLE: unknown[] = [
  { domain_suffix: ["corp.example.com"], outbound: "direct" },
  { domain_keyword: ["adservice"], action: "reject" },
];

const TEXT_PLACEHOLDER = `DOMAIN-SUFFIX,corp.example.com,DIRECT
DOMAIN-KEYWORD,adservice,REJECT
GEOSITE,openai,PROXY`;

export function CustomRules({
  viewMode,
  rawRules,
  onChangeRules,
  rules,
  finalOutbound,
  onChangeFinal,
  groups,
  groupsList,
  nodes,
  readOnly = false,
  onOpenApps,
  onOpenGroups,
  onOpenImport,
  onSwitchText,
}: {
  viewMode: "list" | "text";
  rawRules: unknown[];
  onChangeRules: (next: unknown[]) => void;
  rules: RulesText;
  finalOutbound: string;
  onChangeFinal: (next: string) => void;
  groups: string[];
  groupsList: RouteGroup[];
  nodes: string[];
  readOnly?: boolean;
  onOpenApps: () => void;
  onOpenGroups: () => void;
  onOpenImport: () => void;
  onSwitchText: () => void;
}) {
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);

  const [kind, setKind] = useState<EditableKind>("domain_suffix");
  const [value, setValue] = useState("");
  const [outbound, setOutbound] = useState("proxy");

  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editingVal, setEditingVal] = useState("");

  const inspected = useMemo(
    () =>
      rawRules.map((raw, index) => ({
        index,
        raw,
        info: inspectRule(raw),
      })),
    [rawRules],
  );

  const shadowedMap = useMemo(
    () => findShadowedIndices(rawRules),
    [rawRules],
  );

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return inspected;
    return inspected.filter(({ info }) => {
      const targetLabel = outboundLabel(info.outbound).toLowerCase();
      return (
        info.displayValue.toLowerCase().includes(q) ||
        info.badge.toLowerCase().includes(q) ||
        info.outbound.toLowerCase().includes(q) ||
        targetLabel.includes(q)
      );
    });
  }, [inspected, q]);

  const visible =
    showAll || filtered.length <= INITIAL_LIMIT
      ? filtered
      : filtered.slice(0, INITIAL_LIMIT);

  const addRule = () => {
    const built = buildRuleFromKind(kind, value, outbound);
    if (!built) {
      toast.error(t("proxy.rules.custom.invalidValue"));
      return;
    }
    onChangeRules([built, ...rawRules]);
    setValue("");
  };

  const commitInline = (idx: number, k: EditableKind, out: string) => {
    const built = buildRuleFromKind(k, editingVal, out);
    if (!built) {
      setEditingIdx(null);
      return;
    }
    onChangeRules(rawRules.map((r, i) => (i === idx ? built : r)));
    setEditingIdx(null);
  };

  const moveRule = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= rawRules.length) return;
    const next = [...rawRules];
    [next[idx], next[target]] = [next[target], next[idx]];
    onChangeRules(next);
  };

  const deleteRule = (idx: number) => {
    setEditingIdx(null);
    onChangeRules(rawRules.filter((_, i) => i !== idx));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {viewMode === "list" ? (
        <>
          {/* Compact Search + Quick-Add Strip */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/20 px-3 py-1.5">
            <div className="relative w-44 sm:w-52">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setShowAll(false);
                }}
                placeholder={t("proxy.rules.custom.searchPlaceholder")}
                className="h-7 pr-6 pl-7 text-xs"
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("common.action.clear")}
                  onClick={() => setQuery("")}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>

            {!readOnly && (
              <>
                <span className="hidden h-4 w-px bg-border/70 sm:block" />
                <Select
                  value={kind}
                  onValueChange={(v) => setKind(v as EditableKind)}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t("proxy.rules.custom.kind")}
                    className="w-32 font-mono text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {EDITABLE_KINDS.map((k) => (
                      <SelectItem key={k} value={k} className="font-mono text-xs">
                        {t(`proxy.rules.custom.kinds.${k}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  aria-label={t("proxy.rules.custom.value")}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addRule();
                    }
                  }}
                  placeholder={PLACEHOLDER_BY_KIND[kind]}
                  spellCheck={false}
                  autoCapitalize="off"
                  className="h-7 min-w-36 flex-1 font-mono text-xs"
                />
                <OutboundSelect
                  label={t("proxy.rules.custom.outbound")}
                  value={outbound}
                  onChange={setOutbound}
                  groups={groups}
                  nodes={nodes}
                />
                <Button
                  type="button"
                  size="xs"
                  disabled={!value.trim()}
                  onClick={addRule}
                  className="h-7 px-2.5"
                >
                  <PlusIcon data-icon="inline-start" />
                  {t("common.action.add")}
                </Button>
              </>
            )}
          </div>

          {/* Sticky Column Header */}
          {rawRules.length > 0 && filtered.length > 0 && (
            <div className="hidden h-7 shrink-0 grid-cols-[2.25rem_6.75rem_1fr_9rem_4.5rem] items-center gap-2 border-b border-border/70 bg-muted/30 px-3 text-[11px] font-medium text-muted-foreground sm:grid">
              <span>{t("proxy.rules.custom.colIndex")}</span>
              <span>{t("proxy.rules.custom.colType")}</span>
              <span>{t("proxy.rules.custom.colRule")}</span>
              <span>{t("proxy.rules.custom.colPolicy")}</span>
              <span className="text-right">
                {!readOnly ? t("proxy.rules.custom.colAction") : ""}
              </span>
            </div>
          )}

          {/* Dense Scrollable Rule Rows */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {rawRules.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-xs text-muted-foreground">
                  {t("proxy.rules.custom.empty")}
                </p>
                {!readOnly && (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onChangeRules(EXAMPLE)}
                    >
                      {t("proxy.rules.custom.example")}
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={onOpenImport}
                    >
                      {t("proxy.rules.custom.importSr")}
                    </Button>
                  </div>
                )}
              </div>
            ) : filtered.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                {t("proxy.rules.custom.noMatches")}
              </p>
            ) : (
              <div className="divide-y divide-border/40">
                {visible.map(({ index, raw, info }) => {
                  const isEditing = editingIdx === index && info.editable;
                  const shadowedBy = shadowedMap.get(index);
                  return (
                    <div
                      key={index}
                      className="group grid min-h-8 grid-cols-[1.75rem_auto_1fr_auto] items-center gap-2 px-3 py-1 transition-colors hover:bg-muted/35 sm:grid-cols-[2.25rem_6.75rem_1fr_9rem_4.5rem]"
                    >
                      <span className="text-[11px] text-muted-foreground/70 tabular-nums">
                        {index + 1}
                      </span>

                      <Badge
                        variant="outline"
                        className={cn(
                          "w-fit shrink-0 px-1.5 py-0 font-mono text-[10px]",
                          ruleBadgeTone(info.badge),
                        )}
                      >
                        {info.badge}
                      </Badge>

                      <div className="flex min-w-0 items-center gap-1.5">
                        {isEditing && info.kind ? (
                          <Input
                            autoFocus
                            value={editingVal}
                            onChange={(e) => setEditingVal(e.target.value)}
                            onBlur={() =>
                              commitInline(index, info.kind!, info.outbound)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitInline(index, info.kind!, info.outbound);
                              } else if (e.key === "Escape") {
                                setEditingIdx(null);
                              }
                            }}
                            spellCheck={false}
                            autoCapitalize="off"
                            className="h-6 font-mono text-xs"
                          />
                        ) : (
                          <>
                            {info.appPack?.logo && (
                              <img
                                src={info.appPack.logo}
                                alt=""
                                className="size-3.5 shrink-0 object-contain"
                              />
                            )}
                            {info.editable && !readOnly ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingIdx(index);
                                  setEditingVal(info.displayValue);
                                }}
                                title={info.displayValue}
                                className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left font-mono text-xs hover:bg-muted/70"
                              >
                                {info.displayValue}
                              </button>
                            ) : (
                              <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-0.5">
                                <span
                                  title={info.displayValue}
                                  className="truncate font-mono text-xs text-muted-foreground"
                                >
                                  {info.displayValue}
                                </span>
                                {!readOnly && (
                                  <button
                                    type="button"
                                    onClick={
                                      info.badge === "APP"
                                        ? onOpenApps
                                        : onSwitchText
                                    }
                                    className="shrink-0 text-[11px] text-primary hover:underline"
                                  >
                                    {info.badge === "APP"
                                      ? t("proxy.rules.sections.apps")
                                      : t("proxy.rules.custom.text")}
                                  </button>
                                )}
                              </div>
                            )}
                          </>
                        )}
                        {shadowedBy !== undefined && (
                          <Badge
                            variant="outline"
                            title={t("proxy.rules.custom.shadowedBy", {
                              n: shadowedBy + 1,
                            })}
                            className="shrink-0 border-amber-500/30 bg-amber-500/10 px-1 py-0 text-[10px] text-amber-700 dark:text-amber-300"
                          >
                            {t("proxy.rules.custom.shadowedBy", {
                              n: shadowedBy + 1,
                            })}
                          </Badge>
                        )}
                      </div>

                      <OutboundSelect
                        compact
                        label={t("proxy.rules.custom.outbound")}
                        value={info.outbound}
                        disabled={readOnly}
                        onChange={(nextOut) =>
                          onChangeRules(
                            rawRules.map((r, i) =>
                              i === index
                                ? updateRuleOutbound(raw, nextOut)
                                : r,
                            ),
                          )
                        }
                        groups={groups}
                        nodes={nodes}
                        className="justify-self-end sm:w-full sm:max-w-none sm:justify-self-auto"
                      />

                      <div className="col-span-4 flex items-center justify-end gap-0.5 sm:col-span-1 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                        {!readOnly && (
                          <>
                            {!q && (
                              <>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={t("proxy.rules.groups.moveUp")}
                                  disabled={index === 0}
                                  onClick={() => moveRule(index, -1)}
                                  className="size-6"
                                >
                                  <ArrowUpIcon />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={t("proxy.rules.groups.moveDown")}
                                  disabled={index === rawRules.length - 1}
                                  onClick={() => moveRule(index, 1)}
                                  className="size-6"
                                >
                                  <ArrowDownIcon />
                                </Button>
                              </>
                            )}
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("common.action.delete")}
                              onClick={() => deleteRule(index)}
                              className="size-6 text-muted-foreground hover:text-destructive"
                            >
                              <XIcon />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                {!showAll && filtered.length > INITIAL_LIMIT && (
                  <div className="flex justify-center py-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setShowAll(true)}
                    >
                      {t("proxy.rules.custom.showAll", {
                        count: filtered.length,
                      })}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <CodeEditor
          language="rules"
          ariaLabel={t("proxy.rules.custom.title")}
          value={rules.text}
          readOnly={readOnly}
          onChange={rules.setText}
          placeholder={TEXT_PLACEHOLDER}
          errors={rules.errors}
          statusMeta={t("proxy.rules.custom.totalCount", {
            count: rawRules.length,
          })}
          toolbar={
            <>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
                {groupsList.length > 0 ? (
                  groupsList.map((g) => {
                    const members = groupMembers(g, nodes);
                    const preview = members.length
                      ? members.map(outboundLabel).join(" → ")
                      : t("proxy.rules.groups.noMembers");
                    return (
                      <button
                        key={g.name}
                        type="button"
                        onClick={onOpenGroups}
                        title={`${g.name}: ${preview}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 bg-background px-1.5 py-0.5 text-[11px] hover:bg-muted"
                      >
                        <span className="font-medium text-foreground">
                          {g.name}
                        </span>
                        <span className="max-w-44 truncate text-muted-foreground">
                          ({preview})
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <button
                    type="button"
                    onClick={onOpenGroups}
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {t("proxy.rules.editor.groupsBarEmpty")}
                  </button>
                )}
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={async () => {
                  try {
                    await copyText(rules.text);
                    toast.success(t("proxy.rules.editor.copied"));
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
              >
                <CopyIcon data-icon="inline-start" />
                {t("proxy.rules.editor.copy")}
              </Button>
            </>
          }
        />
      )}

      {/* Pinned Bottom FINAL Rule Bar (List View) */}
      {viewMode === "list" && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-t border-border/70 bg-muted/25 px-3 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Badge
              variant="outline"
              className="shrink-0 px-1.5 py-0 font-mono text-[10px]"
            >
              FINAL
            </Badge>
            <span className="truncate font-medium">{t("proxy.rules.final")}</span>
            <span className="hidden text-muted-foreground tabular-nums sm:inline">
              · {t("proxy.rules.custom.totalCount", { count: rawRules.length })}
            </span>
          </div>
          <OutboundSelect
            compact
            label={t("proxy.rules.final")}
            value={finalOutbound}
            onChange={onChangeFinal}
            groups={groups}
            nodes={nodes}
            disabled={readOnly}
          />
        </div>
      )}
    </div>
  );
}
