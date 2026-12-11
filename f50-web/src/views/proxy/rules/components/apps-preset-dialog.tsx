import { useMemo, useState } from "react";
import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { OutboundSelect } from "./outbound-select";
import {
  APP_PACKS,
  appHint,
  appName,
  type AppPackId,
} from "../../lib/app-packs";
import { applyAppPackSelections, readAppPackStates } from "../rule-row";

/** Dialog for toggling common app rule packs and syncing them directly into the single ordered rule list. */
export function AppsPresetDialog({
  open,
  onOpenChange,
  rules,
  groups,
  nodes,
  readOnly = false,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rules: unknown[];
  groups: string[];
  nodes: string[];
  readOnly?: boolean;
  onApply: (nextRules: unknown[]) => void;
}) {
  const base = useMemo(() => readAppPackStates(rules), [rules]);
  const [edits, setEdits] = useState<Map<AppPackId, string> | null>(null);
  const draft = edits ?? base;

  const handleOpenChange = (next: boolean) => {
    if (!next) setEdits(null);
    onOpenChange(next);
  };

  const toggle = (id: AppPackId, enabled: boolean) => {
    const pack = APP_PACKS.find((p) => p.id === id);
    if (!pack) return;
    setEdits((prev) => {
      const next = new Map(prev ?? base);
      if (enabled) next.set(id, pack.outbound ?? "proxy");
      else next.delete(id);
      return next;
    });
  };

  const setOutbound = (id: AppPackId, outbound: string) => {
    setEdits((prev) => {
      const next = new Map(prev ?? base);
      next.set(id, outbound);
      return next;
    });
  };

  const enableAll = () => {
    setEdits((prev) => {
      const next = new Map(prev ?? base);
      for (const pack of APP_PACKS) {
        if (!next.has(pack.id)) {
          next.set(pack.id, pack.outbound ?? "proxy");
        }
      }
      return next;
    });
  };

  const disableAll = () => setEdits(new Map());

  const apply = () => {
    onApply(applyAppPackSelections(rules, draft));
    setEdits(null);
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t("proxy.apps.title")}
      size="lg"
      footer={
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => handleOpenChange(false)}
          >
            {t("common.action.cancel")}
          </Button>
          {!readOnly && (
            <Button type="button" size="sm" onClick={apply}>
              {t("proxy.rules.appsDialog.apply")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("proxy.apps.count", { count: draft.size })}
          </span>
          {!readOnly && (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={APP_PACKS.every((p) => draft.has(p.id))}
                onClick={enableAll}
              >
                {t("proxy.apps.all")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={draft.size === 0}
                onClick={disableAll}
              >
                {t("proxy.apps.none")}
              </Button>
            </div>
          )}
        </div>

        <div className="grid divide-y overflow-hidden rounded-lg border sm:grid-cols-2 sm:divide-y-0 sm:[&>*]:border-b sm:[&>*:nth-child(odd)]:border-r">
          {APP_PACKS.map((pack) => {
            const outbound = draft.get(pack.id);
            const enabled = outbound !== undefined;
            const Icon = pack.icon;
            const name = appName(pack);
            return (
              <div
                key={pack.id}
                className="flex min-h-12 items-center gap-2.5 px-3 py-1.5"
              >
                {pack.logo ? (
                  <img
                    src={pack.logo}
                    alt=""
                    className={cn(
                      "size-4 shrink-0 object-contain",
                      !enabled && "opacity-60 grayscale",
                    )}
                  />
                ) : (
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      enabled ? "text-primary" : "text-muted-foreground",
                    )}
                  />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium">{name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {appHint(pack)}
                  </span>
                </span>
                {enabled && (
                  <OutboundSelect
                    compact
                    label={t("proxy.apps.where", { name })}
                    value={outbound}
                    disabled={readOnly}
                    onChange={(o) => setOutbound(pack.id, o)}
                    groups={groups}
                    nodes={nodes}
                  />
                )}
                <Switch
                  aria-label={name}
                  checked={enabled}
                  disabled={readOnly}
                  onCheckedChange={(v) => toggle(pack.id, v)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </ResponsiveDialog>
  );
}
