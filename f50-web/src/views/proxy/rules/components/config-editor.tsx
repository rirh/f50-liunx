import {
  type ClipboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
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
  XIcon,
} from "lucide-react";
import { AppsPresetDialog } from "./apps-preset-dialog";
import { CustomRules } from "./custom-rules";
import { GroupsDialog } from "./groups-dialog";
import { ImportConfigDialog } from "./import-config-dialog";
import { ReplacePolicyDialog } from "./replace-policy-dialog";
import { TestRuleDialog } from "./test-rule-dialog";
import { checkRules } from "../../api";
import { duplicateConfigName } from "../../lib/configs";
import { allNodes } from "../../lib/format";
import { renameOutbound, type RouteDoc } from "../../lib/route-doc";
import { extractPolicies } from "../../lib/shadowrocket";
import { useSaveConfig, useSetProxy } from "../../queries";
import type { Config, Profile, RulesInfo } from "../../types";
import { checkSummary } from "../check";
import { loadRuleSource, URL_RE } from "../import-source";
import { effectiveRules, readAppPackStates } from "../rule-row";
import { useRulesText } from "../use-rules-text";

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

  const editor = useRulesText(config.text);
  const { draft, parsed, setDoc, markSaved } = editor;
  const doc: RouteDoc = parsed.ok ? parsed.doc : {};
  const [converting, setConverting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    draft: string;
    info: RulesInfo;
  } | null>(null);
  const checked = checkResult?.draft === draft ? checkResult.info : null;
  const [warnOpen, setWarnOpen] = useState(false);

  const [appsOpen, setAppsOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [importInput, setImportInput] = useState<{
    text: string;
    whole: boolean;
  } | null>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);

  const unifiedRules = useMemo(() => effectiveRules(doc), [doc]);
  const dirty = !readOnly && editor.dirty;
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

  const canSave = dirty && parsed.ok && !save.isPending && !importInput && !converting;

  const onSave = useCallback(() => {
    if (!canSave) return;
    const savedUrl = config.url?.trim();
    save.mutate(
      {
        id: config.id,
        name: config.name,
        text: draft,
        ...(savedUrl ? { url: savedUrl } : {}),
      },
      {
        onSuccess: (c) => {
          markSaved(draft);
          setCheckResult(null);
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
  }, [canSave, config, draft, markSaved, inUse, profile.routing, save]);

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
      { name: dupName, text: draft },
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
      const res = await checkRules(draft);
      setCheckResult({ draft, info: res });
      if (res.warnings?.length) setWarnOpen(true);
    } catch (e) {
      toast.error(t("proxy.rules.checkFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setChecking(false);
    }
  };

  const removeGroup = (i: number) => {
    const gone = groups[i].name;
    setDoc({
      ...renameOutbound(doc, gone, "proxy"),
      groups: groups.filter((_, j) => j !== i),
    });
  };

  const renameGroup = (i: number, from: string, to: string) => {
    setDoc({
      ...renameOutbound(doc, from, to),
      groups: groups.map((g, j) => (j === i ? { ...g, name: to } : g)),
    });
  };

  const pasteRules = async (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const input = event.clipboardData.getData("text");
    const raw = input.trim();
    if (!raw) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const whole =
      !draft.trim() || (selectionStart === 0 && selectionEnd === draft.length);
    // Keep ordinary YAML fragments and field values in the textarea.
    if (!whole) {
      if (parsed.ok && /^(?:\{\s*"|\[\s*\{|\[Rule\]|[A-Z-]+,)/i.test(raw)) {
        event.preventDefault();
        setImportInput({ text: input, whole: false });
      }
      return;
    }
    event.preventDefault();
    if (URL_RE.test(raw)) {
      setImportInput({ text: raw, whole: true });
      return;
    }
    setConverting(true);
    try {
      const source = await loadRuleSource(input);
      editor.setDraft(source.yaml);
      if (source.warnings.length)
        toast.warning(t("proxy.rules.importDialog.applied"), {
          description: source.warnings.join(t("proxy.listSep")),
        });
    } catch (e) {
      toast.error(t("proxy.rules.importDialog.failed"), {
        description: errorMessage(e),
      });
    } finally {
      setConverting(false);
    }
  };

  const info = checked ?? (dirty ? null : config.info);
  const warnings = info?.warnings ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {converting && (
        <div role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {t("proxy.rules.importDialog.converting")}
        </div>
      )}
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
              onClick={() => setCheckResult(null)}
              title={checkSummary(draft, checked, readOnly)}
              className="inline-flex h-5 items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 text-[11px] text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
            >
              <CheckIcon className="size-3" />
              {t("proxy.rules.check.ok")}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <fieldset
            className="flex min-w-0 flex-wrap items-center gap-1"
            disabled={!parsed.ok || converting}
          >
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
                onClick={() => setImportInput({ text: "", whole: false })}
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
          </fieldset>

          {readOnly ? (
            <PendingButton
              size="xs"
              pending={save.isPending}
              disabled={!parsed.ok}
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

      <CustomRules
        editor={editor}
        count={unifiedRules.length}
        readOnly={readOnly || converting}
        onPaste={pasteRules}
      />

      {/* Modals Acting on the Single Rule List */}
      <AppsPresetDialog
        open={appsOpen}
        onOpenChange={setAppsOpen}
        rules={unifiedRules}
        groups={groupNames}
        nodes={nodeNames}
        readOnly={readOnly}
        onApply={(rules) => setDoc({ ...doc, rules, apps: undefined })}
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

      <ImportConfigDialog
        open={importInput !== null}
        initialInput={importInput?.text ?? ""}
        whole={importInput?.whole ?? false}
        onOpenChange={(open) => !open && setImportInput(null)}
        groups={groupNames}
        nodes={nodeNames}
        current={doc}
        draft={draft}
        onImport={editor.setDraft}
      />

      <ReplacePolicyDialog
        open={replaceOpen}
        onOpenChange={setReplaceOpen}
        doc={doc}
        groups={groupNames}
        nodes={nodeNames}
        onApply={setDoc}
      />

      {testOpen && (
        <TestRuleDialog
          onOpenChange={setTestOpen}
          configId={config.id}
          text={draft}
        />
      )}
    </div>
  );
}
