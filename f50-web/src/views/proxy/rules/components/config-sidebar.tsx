import { useMemo, useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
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
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ImportIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { ImportConfigDialog } from "./import-config-dialog";
import {
  duplicateConfigName,
  isBuiltin,
  nextConfigName,
} from "../../lib/configs";
import { type ParsedDoc, parseYamlDoc } from "../../lib/route-doc";
import { exportShadowrocketConf } from "../../lib/shadowrocket";
import { useDeleteConfig, useSaveConfig, useSetProxy } from "../../queries";
import type { Config, Profile } from "../../types";
import {
  loadRuleSource,
  type RuleSource,
  URL_RE,
} from "../import-source";

function configMeta(parsed: ParsedDoc): string {
  if (!parsed.ok) return t("proxy.rules.rawShort");
  const count =
    (parsed.doc.rules ?? []).length + (parsed.doc.apps ?? []).length;
  return t("proxy.rules.sidebarCount", { count });
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function ConfigRowMenu({
  config,
  parsed,
  activeConfigId,
  refreshing,
  pending,
  side = "right",
  align = "start",
  onOpenChange,
  onActivate,
  onEditMeta,
  onRefresh,
  onDuplicate,
  onDelete,
}: {
  config: Config;
  parsed: ParsedDoc;
  activeConfigId: string;
  refreshing: boolean;
  pending: boolean;
  side?: "right" | "bottom";
  align?: "start" | "end";
  onOpenChange?: (open: boolean) => void;
  onActivate: () => void;
  onEditMeta: () => void;
  onRefresh: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const builtin = isBuiltin(config);
  const isActive = config.id === activeConfigId;
  const hasUrl = Boolean(config.url?.trim() && URL_RE.test(config.url.trim()));

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("proxy.rules.sections.tools")}
          onClick={(e) => e.stopPropagation()}
          className="size-5 text-muted-foreground hover:text-foreground"
        >
          <MoreHorizontalIcon className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} className="w-48">
        {!isActive && (
          <DropdownMenuItem disabled={pending} onSelect={onActivate}>
            <CheckIcon />
            {t("proxy.rules.use")}
          </DropdownMenuItem>
        )}
        {!builtin && (
          <DropdownMenuItem disabled={config.pending_import} onSelect={onEditMeta}>
            <PencilIcon />
            {t("proxy.rules.editMeta")}
          </DropdownMenuItem>
        )}
        {!builtin && hasUrl && (
          <DropdownMenuItem disabled={refreshing || pending} onSelect={onRefresh}>
            <RefreshCwIcon />
            {t("proxy.rules.refresh")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={pending || config.pending_import} onSelect={onDuplicate}>
          <CopyIcon />
          {t("proxy.rules.duplicate")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {parsed.ok && (
          <>
            <DropdownMenuItem
              onSelect={() =>
                downloadText(
                  `${config.name.trim() || config.id}.yaml`,
                  config.text,
                  "application/yaml;charset=utf-8",
                )
              }
            >
              <DownloadIcon />
              {t("proxy.rules.sections.exportYaml")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                downloadText(
                  `${config.name.trim() || config.id}.conf`,
                  exportShadowrocketConf(parsed.doc, {
                    name: config.name.trim() || config.name,
                    updateUrl: config.url?.trim() || undefined,
                  }),
                  "text/plain;charset=utf-8",
                )
              }
            >
              <DownloadIcon />
              {t("proxy.rules.sections.exportConf")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={async () => {
                try {
                  await copyText(
                    exportShadowrocketConf(parsed.doc, {
                      name: config.name.trim() || config.name,
                      updateUrl: config.url?.trim() || undefined,
                    }),
                  );
                  toast.success(t("proxy.rules.sections.copiedConf"));
                } catch (e) {
                  toast.error(errorMessage(e));
                }
              }}
            >
              <CopyIcon />
              {t("proxy.rules.sections.copyConf")}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem
          onSelect={() =>
            downloadText(
              `${config.name.trim() || config.id}.${parsed.ok ? "json" : "txt"}`,
              parsed.ok ? JSON.stringify(parsed.doc, null, 2) : config.text,
              parsed.ok ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
            )
          }
        >
          <DownloadIcon />
          {parsed.ok
            ? t("proxy.rules.sections.exportJson")
            : t("proxy.rules.sections.exportOriginal")}
        </DropdownMenuItem>
        {!builtin && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2Icon />
              {t("proxy.rules.delete")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ConfigSidebar({
  profile,
  selectedId,
  onSelect,
  onCreated,
  onDeleted,
  dirty,
}: {
  profile: Profile;
  selectedId: string;
  onSelect: (id: string) => void;
  onCreated: (config: Config) => void;
  onDeleted: (id: string) => void;
  dirty: boolean;
}) {
  const save = useSaveConfig();
  const remove = useDeleteConfig();
  const set = useSetProxy();

  const [importOpen, setImportOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [partial, setPartial] = useState<{
    config: Config;
    source: RuleSource;
  } | null>(null);
  const [metaTarget, setMetaTarget] = useState<Config | null>(null);
  const [metaName, setMetaName] = useState("");
  const [metaUrl, setMetaUrl] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Config | null>(null);

  const documents = useMemo(() => {
    const map = new Map<string, ParsedDoc>();
    for (const config of profile.configs) {
      map.set(
        config.id,
        config.pending_import
          ? { ok: false, reason: t("proxy.rules.pendingImport") }
          : parseYamlDoc(config.text),
      );
    }
    return map;
  }, [profile.configs]);

  // The device owns the default document. New configs start from the same YAML.
  const create = () =>
    save.mutate(
      { name: nextConfigName(profile.configs), text: profile.configs[0].text },
      { onSuccess: (c) => onCreated(c) },
    );

  const activate = (c: Config) =>
    set.mutate(
      { active_config: c.id },
      {
        onSuccess: () => toast.success(t("proxy.rules.switched", { name: c.name })),
      },
    );

  const duplicate = (c: Config) => {
    const parsed = documents.get(c.id)!;
    if (!parsed.ok) {
      toast.error(parsed.reason);
      return;
    }
    save.mutate(
      { name: duplicateConfigName(c.name, profile.configs), text: c.text },
      {
        onSuccess: (next) => {
          toast.success(t("proxy.rules.duplicated", { name: next.name }));
          onCreated(next);
        },
      },
    );
  };

  const openMeta = (c: Config) => {
    setMetaName(c.name);
    setMetaUrl(c.url ?? "");
    setMetaTarget(c);
  };

  const applyRefresh = (config: Config, source: RuleSource) => {
    save.mutate(
      {
        id: config.id,
        name: config.name,
        text: source.yaml,
        url: config.url?.trim(),
      },
      {
        onSuccess: (saved) => {
          if (saved.info?.warnings?.length) {
            toast.warning(t("proxy.rules.savedWarn"), {
              description: saved.info.warnings.join(t("proxy.listSep")),
            });
          } else {
            toast.success(t("proxy.rules.saved"));
          }
        },
      },
    );
  };

  const refreshConfig = async (c: Config) => {
    const rawUrl = c.url?.trim() ?? "";
    if (!rawUrl || !URL_RE.test(rawUrl)) return;
    if (dirty && c.id === selectedId) {
      toast.warning(t("proxy.rules.refreshDirty"));
      return;
    }
    setRefreshingId(c.id);
    try {
      const source = await loadRuleSource(rawUrl);
      if (source.warnings.length) setPartial({ config: c, source });
      else applyRefresh(c, source);
    } catch (e) {
      toast.error(t("proxy.rules.importDialog.failed"), {
        description: errorMessage(e),
      });
    } finally {
      setRefreshingId(null);
    }
  };

  const metaUrlInvalid =
    Boolean(metaUrl.trim()) && !URL_RE.test(metaUrl.trim());
  const selectedConfig =
    profile.configs.find((c) => c.id === selectedId) ?? profile.configs[0];
  const anyPending = refreshingId !== null || save.isPending || remove.isPending || set.isPending;

  return (
    <>
      {/* Desktop compact source list with hover row menu */}
      <aside className="hidden min-h-0 shrink-0 flex-col border-r border-border/70 bg-muted/25 md:flex md:w-52 lg:w-56">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/70 px-2.5">
          <span className="text-xs font-semibold text-muted-foreground">
            {t("proxy.rules.configsTitle")}
          </span>
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={save.isPending}
              aria-label={t("proxy.rules.importConfig")}
              title={t("proxy.rules.importConfig")}
              onClick={() => setImportOpen(true)}
            >
              <ImportIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={save.isPending}
              aria-label={t("proxy.rules.new")}
              title={t("proxy.rules.new")}
              onClick={create}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1">
          {profile.configs.map((c) => {
            const selected = c.id === selectedId;
            const parsed = documents.get(c.id)!;
            const isActive = c.id === profile.active_config;
            const builtin = isBuiltin(c);
            const hasWarn = Boolean(c.info?.warnings?.length);
            const menuOpen = openMenuId === c.id;

            return (
              <div
                key={c.id}
                className={cn(
                  "group relative flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors",
                  selected
                    ? "bg-accent font-medium text-accent-foreground shadow-2xs"
                    : "text-foreground/85 hover:bg-accent/50",
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelect(c.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      isActive ? "bg-emerald-500" : "bg-transparent",
                    )}
                    title={isActive ? t("proxy.rules.inUse") : undefined}
                  />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {builtin && (
                    <Badge
                      variant="outline"
                      className="shrink-0 px-1 py-0 text-[10px] leading-tight font-normal"
                    >
                      {t("proxy.rules.builtinBadge")}
                    </Badge>
                  )}
                  {hasWarn && (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      title={t("proxy.rules.warnings", {
                        count: c.info?.warnings?.length ?? 0,
                      })}
                    />
                  )}
                </button>

                <div className="relative flex h-5 shrink-0 items-center justify-end">
                  <span
                    className={cn(
                      "text-[11px] font-normal text-muted-foreground tabular-nums transition-opacity",
                      menuOpen
                        ? "opacity-0"
                        : "group-focus-within:opacity-0 group-hover:opacity-0",
                    )}
                  >
                    {configMeta(parsed)}
                  </span>
                  <div
                    className={cn(
                      "absolute right-0 flex items-center transition-opacity",
                      menuOpen
                        ? "pointer-events-auto opacity-100"
                        : "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
                    )}
                  >
                    <ConfigRowMenu
                      config={c}
                      parsed={parsed}
                      activeConfigId={profile.active_config}
                      refreshing={refreshingId === c.id}
                      pending={anyPending}
                      onOpenChange={(open) => setOpenMenuId(open ? c.id : null)}
                      onActivate={() => activate(c)}
                      onEditMeta={() => openMeta(c)}
                      onRefresh={() => void refreshConfig(c)}
                      onDuplicate={() => duplicate(c)}
                      onDelete={() => setDeleteTarget(c)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Mobile compact switcher */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/70 bg-muted/20 px-2.5 py-1.5 md:hidden">
        <Select value={selectedId} onValueChange={onSelect}>
          <SelectTrigger size="sm" className="min-w-0 flex-1 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {profile.configs.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
                {c.id === profile.active_config
                  ? ` (${t("proxy.rules.inUse")})`
                  : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedConfig && (
          <ConfigRowMenu
            config={selectedConfig}
            parsed={documents.get(selectedConfig.id)!}
            activeConfigId={profile.active_config}
            refreshing={refreshingId === selectedConfig.id}
            pending={anyPending}
            side="bottom"
            align="end"
            onActivate={() => activate(selectedConfig)}
            onEditMeta={() => openMeta(selectedConfig)}
            onRefresh={() => void refreshConfig(selectedConfig)}
            onDuplicate={() => duplicate(selectedConfig)}
            onDelete={() => setDeleteTarget(selectedConfig)}
          />
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          disabled={save.isPending}
          aria-label={t("proxy.rules.importConfig")}
          onClick={() => setImportOpen(true)}
        >
          <ImportIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          disabled={save.isPending}
          aria-label={t("proxy.rules.new")}
          onClick={create}
        >
          <PlusIcon />
        </Button>
      </div>

      <ImportConfigDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        configs={profile.configs}
        onImported={onCreated}
      />

      <AlertDialog
        open={partial !== null}
        onOpenChange={(open) => !open && setPartial(null)}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("proxy.rules.refreshPartial", { name: partial?.config.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {partial?.source.warnings.join(t("proxy.listSep"))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (partial) applyRefresh(partial.config, partial.source);
              }}
            >
              {t("proxy.rules.refresh")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <FormDialog
        open={metaTarget !== null}
        onOpenChange={(open) => !open && setMetaTarget(null)}
        title={t("proxy.rules.editMeta")}
        formId="proxy-config-meta-form"
        size="sm"
        pending={save.isPending}
        dirty={
          Boolean(metaTarget) &&
          !metaUrlInvalid &&
          Boolean(metaName.trim()) &&
          (metaName.trim() !== metaTarget?.name ||
            metaUrl.trim() !== (metaTarget?.url ?? ""))
        }
        submitText={t("common.action.save")}
      >
        <form
          id="proxy-config-meta-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!metaTarget || !metaName.trim() || metaUrlInvalid) return;
            save.mutate(
              {
                id: metaTarget.id,
                name: metaName.trim(),
                text: metaTarget.text,
                url: metaUrl.trim(),
              },
              {
                onSuccess: () => {
                  toast.success(t("proxy.rules.saved"));
                  setMetaTarget(null);
                },
              },
            );
          }}
        >
          <Field data-invalid={!metaName.trim() || undefined}>
            <FieldLabel htmlFor="cfg-meta-name">
              {t("proxy.rules.name")}
            </FieldLabel>
            <Input
              id="cfg-meta-name"
              value={metaName}
              onChange={(e) => setMetaName(e.target.value)}
            />
          </Field>
          <Field data-invalid={metaUrlInvalid || undefined}>
            <FieldLabel htmlFor="cfg-meta-url">
              {t("proxy.rules.link")}
            </FieldLabel>
            <Input
              id="cfg-meta-url"
              value={metaUrl}
              placeholder={t("proxy.rules.linkOptional")}
              inputMode="url"
              spellCheck={false}
              autoCapitalize="off"
              className="font-mono text-xs"
              onChange={(e) => setMetaUrl(e.target.value)}
            />
          </Field>
        </form>
      </FormDialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("proxy.rules.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("proxy.rules.deleteBody", { name: deleteTarget?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (!deleteTarget) return;
                const goneId = deleteTarget.id;
                remove.mutate(goneId, {
                  onSuccess: () => {
                    setDeleteTarget(null);
                    onDeleted(goneId);
                  },
                });
              }}
            >
              {t("common.action.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
