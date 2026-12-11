import { useCallback, useEffect, useMemo, useState } from "react";
import { PendingButton } from "@/components/f50/pending-button";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import {
  AppWindowIcon,
  ArrowRightLeftIcon,
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  FileDownIcon,
  FlaskConicalIcon,
  LayersIcon,
  ListChecksIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { AppsPresetDialog } from "./apps-preset-dialog";
import { CodeEditor, type CodeError } from "./code-editor";
import { CustomRules } from "./custom-rules";
import { GroupsDialog } from "./groups-dialog";
import { ReplacePolicyDialog } from "./replace-policy-dialog";
import { ShadowrocketImportDialog } from "./shadowrocket-import-dialog";
import { TestRuleDialog } from "./test-rule-dialog";
import { checkRules, fetchConfig } from "../../api";
import { duplicateConfigName } from "../../lib/configs";
import { allNodes } from "../../lib/format";
import {
  compactJson,
  docForSave,
  formatDoc,
  parseDoc,
  renameOutbound,
  type RouteDoc,
  sameDoc,
} from "../../lib/route-doc";
import type { RuleJSON } from "../../lib/rules-text";
import {
  convertRemoteConfigText,
  extractPolicies,
  looksLikeShadowrocket,
} from "../../lib/shadowrocket";
import { useSaveConfig, useSetProxy } from "../../queries";
import type { Config, Profile, RulesInfo } from "../../types";
import { checkSummary } from "../check";
import { effectiveRules, readAppPackStates } from "../rule-row";
import { FORMATS, PARSERS, useRulesText } from "../use-rules-text";

const VIEW_KEY = "f50.proxy.rules.viewMode";

type ViewMode = "list" | "text" | "json";

function storedViewMode(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "text" || v === "json" ? v : "list";
  } catch {
    return "list";
  }
}

function jsonErrorLine(text: string): CodeError | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (e) {
    const msg = (e as Error).message || t("proxy.rules.jsonBad");
    const lineMatch = /\bline\s+(\d+)/i.exec(msg);
    if (lineMatch) {
      return { line: Math.max(1, Number(lineMatch[1])), message: msg };
    }
    const posMatch = /\bposition\s+(\d+)/i.exec(msg);
    if (posMatch) {
      const offset = Math.min(Number(posMatch[1]), text.length);
      const line = text.slice(0, offset).split("\n").length;
      return { line, message: msg };
    }
    return { line: 1, message: msg };
  }
}

export function ConfigEditor({
  profile,
  config,
  readOnly = false,
  onDirtyChange,
  onNavigateConfig,
}: {
  profile: Profile;
  config: Config;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onNavigateConfig: (id: string | null) => void;
}) {
  const save = useSaveConfig();
  const set = useSetProxy();

  const [draft, setDraft] = useState(config.text);

  const initialParsed = parseDoc(config.text);
  const [viewMode, setViewMode] = useState<ViewMode>(
    initialParsed.ok ? storedViewMode() : "json",
  );
  const [checking, setChecking] = useState(false);
  const [converting, setConverting] = useState(false);
  const [checked, setChecked] = useState<RulesInfo | null>(null);
  const [warnOpen, setWarnOpen] = useState(false);

  const [appsOpen, setAppsOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);

  const parsed = parseDoc(draft);
  const doc: RouteDoc = useMemo(
    () => (parsed.ok ? parsed.doc : {}),
    [parsed],
  );
  const setDoc = useCallback(
    (next: RouteDoc) => {
      if (readOnly) return;
      setDraft(formatDoc(next));
      setChecked(null);
    },
    [readOnly],
  );

  const unifiedRules = useMemo(() => effectiveRules(doc), [doc]);
  const setUnifiedRules = useCallback(
    (nextRules: unknown[]) => {
      setDoc({ ...doc, rules: nextRules, apps: undefined });
    },
    [doc, setDoc],
  );

  const rules = useRulesText(unifiedRules, doc.final ?? "proxy", (r, f) =>
    setDoc({
      ...doc,
      rules: r,
      apps: undefined,
      ...(f !== undefined ? { final: f } : {}),
    }),
  );

  const jsonErr = useMemo(() => jsonErrorLine(draft), [draft]);

  const activeView: ViewMode = parsed.ok ? viewMode : "json";

  useEffect(() => {
    if (activeView === "text" && rules.mode !== "text" && !rules.error) {
      rules.setMode("text");
    }
  }, [activeView, rules]);

  const switchView = (next: ViewMode) => {
    if (activeView === "text" && rules.error) {
      toast.error(rules.error);
      return;
    }
    if (activeView === "json" && !parsed.ok) {
      toast.error(parsed.reason);
      return;
    }
    if (next === "text" && rules.mode !== "text") {
      if (!rules.setMode("text")) return;
    }
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // ignore storage failure
    }
    setViewMode(next);
  };

  const dirty = !readOnly && !sameDoc(draft, config.text);
  const inUse = config.id === profile.active_config;

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const nodeNames = allNodes(profile)
    .filter((n) => !n.problem)
    .map((n) => n.name);
  const groups = doc.groups ?? [];
  const groupNames = groups.map((g) => g.name);
  const activeAppsCount = useMemo(
    () => (parsed.ok ? readAppPackStates(unifiedRules).size : 0),
    [parsed.ok, unifiedRules],
  );
  const missingCount = parsed.ok
    ? extractPolicies(doc, groupNames, nodeNames).filter(
        (p) => p.kind === "missing",
      ).length
    : 0;

  const invalid = parsed.ok && Boolean(rules.error);
  const canSave = dirty && !invalid;

  const onSave = useCallback(() => {
    if (!canSave) return;
    const savedUrl = config.url?.trim();
    save.mutate(
      {
        id: config.id,
        name: config.name,
        text: docForSave(draft),
        ...(savedUrl ? { url: savedUrl } : {}),
      },
      {
        onSuccess: (c) => {
          setDraft(c.text);
          const warnings = c.info?.warnings ?? [];
          if (warnings.length) {
            setWarnOpen(true);
            toast.warning(t("proxy.rules.savedWarn"), {
              description: warnings.join(t("proxy.listSep")),
            });
          } else {
            toast.success(
              inUse && profile.routing === "rule"
                ? t("proxy.rules.savedLive")
                : t("proxy.rules.saved"),
            );
          }
        },
      },
    );
  }, [canSave, config.id, config.name, config.url, draft, inUse, profile.routing, save]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canSave && !save.isPending) onSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSave, onSave, save.isPending]);

  const duplicate = () => {
    const dupName = duplicateConfigName(config.name, profile.configs);
    save.mutate(
      { name: dupName, text: docForSave(draft) },
      {
        onSuccess: (c) => {
          toast.success(t("proxy.rules.duplicated", { name: c.name }));
          onNavigateConfig(c.id);
        },
      },
    );
  };

  const check = async () => {
    setChecking(true);
    try {
      const res = await checkRules(docForSave(draft));
      setChecked(res);
      if (res.warnings?.length) setWarnOpen(true);
    } catch (e) {
      toast.error(t("proxy.rules.checkFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setChecking(false);
    }
  };

  const convertDraftSr = async () => {
    if (readOnly) return;
    setConverting(true);
    try {
      const converted = await convertRemoteConfigText(
        draft,
        async (u) => (await fetchConfig(u)).text,
      );
      setDraft(converted.text);
      setChecked(null);
      setViewMode("list");
      if (converted.converted) {
        toast.success(
          t("proxy.rules.shadowrocketConverted", {
            count: converted.converted.count,
          }),
        );
      }
    } catch (e) {
      toast.error(t("proxy.rules.fetchFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setConverting(false);
    }
  };

  const formatJson = () => {
    try {
      setDraft(`${compactJson(JSON.parse(draft))}\n`);
    } catch {
      toast.error(t("proxy.rules.jsonBad"));
    }
  };

  const removeGroup = (i: number) => {
    const gone = groups[i].name;
    const nextRules = unifiedRules.map((r) =>
      r &&
      typeof r === "object" &&
      (r as { outbound?: unknown }).outbound === gone
        ? { ...(r as Record<string, unknown>), outbound: "proxy" }
        : r,
    );
    setDoc({
      ...doc,
      groups: groups.filter((_, j) => j !== i),
      rules: nextRules,
      apps: undefined,
      final: doc.final === gone ? "proxy" : doc.final,
    });
  };

  const renameGroup = (i: number, from: string, to: string) => {
    const next = renameOutbound(
      { ...doc, rules: unifiedRules, apps: undefined },
      from,
      to,
    );
    setDoc({
      ...next,
      groups: groups.map((g, j) => (j === i ? { ...g, name: to } : g)),
    });
  };

  const importShadowrocket = (
    imported: RuleJSON[],
    importMode: "append" | "replace",
  ) => {
    if (activeView === "list") {
      setUnifiedRules(
        importMode === "append" ? [...unifiedRules, ...imported] : imported,
      );
      return;
    }
    const existing = PARSERS.text(rules.text);
    const list = typeof existing === "string" ? [] : existing;
    const next = importMode === "append" ? [...list, ...imported] : imported;
    rules.setText(FORMATS.text(next, doc.final ?? "proxy"));
  };

  const info = checked ?? (dirty ? null : config.info);
  const warnings = info?.warnings ?? [];
  const srDetected = !parsed.ok && looksLikeShadowrocket(draft);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Compact Qt-style Rule Toolbar */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-background px-3 py-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-semibold">{config.name}</span>
          {readOnly && (
            <Badge
              variant="outline"
              className="px-1.5 py-0 text-[10px] font-normal"
            >
              {t("proxy.rules.builtinBadge")}
            </Badge>
          )}
          {inUse ? (
            <Badge className="gap-1 bg-emerald-500/12 px-1.5 py-0 text-[11px] text-emerald-700 hover:bg-emerald-500/12 dark:text-emerald-300">
              <CheckIcon className="size-3" />
              {t("proxy.rules.inUse")}
            </Badge>
          ) : (
            <PendingButton
              size="xs"
              variant="outline"
              pending={set.isPending}
              onClick={() =>
                set.mutate(
                  { active_config: config.id },
                  {
                    onSuccess: () =>
                      toast.success(
                        t("proxy.rules.switched", { name: config.name }),
                      ),
                  },
                )
              }
            >
              {t("proxy.rules.useShort")}
            </PendingButton>
          )}
          {dirty && (
            <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-[11px]">
              <span className="size-1.5 rounded-full bg-amber-500" />
              {t("proxy.rules.unsaved")}
            </Badge>
          )}
          {warnings.length > 0 && (
            <button
              type="button"
              onClick={() => setWarnOpen((v) => !v)}
              className="inline-flex h-5 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 text-[11px] text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
            >
              <CircleAlertIcon className="size-3" />
              {t("proxy.rules.warnings", { count: warnings.length })}
            </button>
          )}
          {checked && !warnings.length && (
            <button
              type="button"
              onClick={() => setChecked(null)}
              title={checkSummary(draft, checked, readOnly)}
              className="inline-flex h-5 items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 text-[11px] text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
            >
              <CheckIcon className="size-3" />
              {t("proxy.rules.check.ok")}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {parsed.ok && (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setAppsOpen(true)}
              >
                <AppWindowIcon data-icon="inline-start" />
                {t("proxy.rules.sections.apps")}
                {activeAppsCount > 0 && (
                  <span className="ml-0.5 text-muted-foreground tabular-nums">
                    ({activeAppsCount})
                  </span>
                )}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setGroupsOpen(true)}
              >
                <LayersIcon data-icon="inline-start" />
                {t("proxy.rules.sections.groupsShort")}
                {groups.length > 0 && (
                  <span className="ml-0.5 text-muted-foreground tabular-nums">
                    ({groups.length})
                  </span>
                )}
              </Button>
              {!readOnly && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setImportOpen(true)}
                >
                  <FileDownIcon data-icon="inline-start" />
                  {t("proxy.rules.custom.importShort")}
                </Button>
              )}
              {!readOnly && (
                <Button
                  type="button"
                  size="xs"
                  variant={missingCount > 0 ? "destructive" : "outline"}
                  onClick={() => setReplaceOpen(true)}
                >
                  <ArrowRightLeftIcon data-icon="inline-start" />
                  {t("proxy.rules.sections.replacePolicy")}
                  {missingCount > 0 && ` (${missingCount})`}
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setTestOpen(true)}
              >
                <FlaskConicalIcon data-icon="inline-start" />
                {t("proxy.rules.custom.testShort")}
              </Button>
              <PendingButton
                type="button"
                size="xs"
                variant="outline"
                pending={checking}
                disabled={!draft.trim()}
                onClick={() => void check()}
              >
                <ListChecksIcon data-icon="inline-start" />
                {t("proxy.rules.check.run")}
              </PendingButton>
              <AnimatedSegmentedTabs
                label={t("proxy.rules.custom.mode")}
                value={activeView}
                onValueChange={switchView}
                options={[
                  { value: "list", label: t("proxy.rules.custom.list") },
                  { value: "text", label: t("proxy.rules.custom.text") },
                  { value: "json", label: "JSON" },
                ]}
                listClassName="h-7 p-0.5"
                triggerClassName="px-2 text-xs"
              />
            </>
          )}

          {!parsed.ok && (
            <PendingButton
              type="button"
              size="xs"
              variant="outline"
              pending={checking}
              disabled={!draft.trim()}
              onClick={() => void check()}
            >
              <ListChecksIcon data-icon="inline-start" />
              {t("proxy.rules.check.run")}
            </PendingButton>
          )}

          {readOnly ? (
            <PendingButton
              size="xs"
              pending={save.isPending}
              onClick={duplicate}
            >
              <CopyIcon data-icon="inline-start" />
              {t("proxy.rules.copyAsNew")}
            </PendingButton>
          ) : (
            <PendingButton
              size="xs"
              pending={save.isPending}
              disabled={!canSave}
              onClick={onSave}
            >
              {t("common.action.save")}
            </PendingButton>
          )}
        </div>
      </div>

      {/* Collapsible Check Warnings Drawer */}
      {warnOpen && warnings.length > 0 && (
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          <ul className="flex list-disc flex-col gap-0.5 pl-4">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <button
            type="button"
            aria-label={t("common.action.close")}
            onClick={() => setWarnOpen(false)}
            className="shrink-0 p-0.5 opacity-70 hover:opacity-100"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}

      {/* Raw JSON Parse Warning */}
      {!parsed.ok && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/5 px-3 py-1.5 text-xs text-destructive">
          <div className="flex min-w-0 items-center gap-1.5">
            <CircleAlertIcon className="size-3.5 shrink-0" />
            <span className="truncate">
              {t("proxy.rules.rawOnly")}: {parsed.reason}
            </span>
          </div>
          {srDetected && !readOnly && (
            <PendingButton
              size="xs"
              pending={converting}
              onClick={() => void convertDraftSr()}
            >
              <SparklesIcon data-icon="inline-start" />
              {t("proxy.rules.sections.srConvert")}
            </PendingButton>
          )}
        </div>
      )}

      {/* Unified Editor Workspace */}
      {activeView === "json" ? (
        <CodeEditor
          language="json"
          ariaLabel={t("proxy.rules.json")}
          value={draft}
          readOnly={readOnly}
          onChange={(next) => {
            setDraft(next);
            setChecked(null);
          }}
          errors={jsonErr ? [jsonErr] : []}
          statusMeta={
            parsed.ok
              ? t("proxy.rules.custom.totalCount", {
                  count: unifiedRules.length,
                })
              : undefined
          }
          toolbar={
            <>
              <span className="font-mono text-muted-foreground">
                {t("proxy.rules.json")}
              </span>
              <div className="ml-auto flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      await copyText(draft);
                      toast.success(t("proxy.rules.editor.copied"));
                    } catch (e) {
                      toast.error(errorMessage(e));
                    }
                  }}
                >
                  <CopyIcon data-icon="inline-start" />
                  {t("proxy.rules.editor.copy")}
                </Button>
                {!readOnly && (
                  <>
                    <Button size="xs" variant="ghost" onClick={formatJson}>
                      {t("proxy.rules.format")}
                    </Button>
                    {draft !== config.text && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setDraft(config.text);
                          setChecked(null);
                        }}
                      >
                        {t("common.action.reset")}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </>
          }
        />
      ) : (
        <CustomRules
          viewMode={activeView}
          rawRules={unifiedRules}
          onChangeRules={setUnifiedRules}
          rules={rules}
          finalOutbound={doc.final ?? "proxy"}
          onChangeFinal={(final) => !readOnly && setDoc({ ...doc, final })}
          groups={groupNames}
          groupsList={groups}
          nodes={nodeNames}
          readOnly={readOnly}
          onOpenApps={() => setAppsOpen(true)}
          onOpenGroups={() => setGroupsOpen(true)}
          onOpenImport={() => setImportOpen(true)}
          onSwitchText={() => switchView("text")}
        />
      )}

      {/* Modals Acting on the Single Rule List */}
      <AppsPresetDialog
        open={appsOpen}
        onOpenChange={setAppsOpen}
        rules={unifiedRules}
        groups={groupNames}
        nodes={nodeNames}
        readOnly={readOnly}
        onApply={setUnifiedRules}
      />

      <GroupsDialog
        open={groupsOpen}
        onOpenChange={setGroupsOpen}
        groups={groups}
        nodes={nodeNames}
        readOnly={readOnly}
        onChange={(g) => setDoc({ ...doc, groups: g })}
        onRename={renameGroup}
        onRemove={removeGroup}
      />

      <ShadowrocketImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        groups={groupNames}
        nodes={nodeNames}
        onImport={importShadowrocket}
      />

      <ReplacePolicyDialog
        open={replaceOpen}
        onOpenChange={setReplaceOpen}
        doc={doc}
        groups={groupNames}
        nodes={nodeNames}
        onApply={(nextDoc) =>
          setDoc({
            ...nextDoc,
            rules: effectiveRules(nextDoc),
            apps: undefined,
          })
        }
      />

      <TestRuleDialog
        open={testOpen}
        onOpenChange={setTestOpen}
        doc={doc}
      />
    </div>
  );
}
