import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { QueryState } from "@/components/f50/query-state";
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
import { t } from "@/i18n";
import { CircleAlertIcon } from "lucide-react";
import { ConfigEditor } from "./components/config-editor";
import { ConfigSidebar } from "./components/config-sidebar";
import { isBuiltin, routingLabel } from "../lib/configs";
import { useProfile } from "../queries";

/** 分流: full-bleed, compact split-routing editor with a single unified rule workspace. */
export default function RulesPage() {
  const [params, setParams] = useSearchParams();
  const requestedId = params.get("id");
  const profile = useProfile();

  const [dirty, setDirty] = useState(false);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);

  const navigateConfig = useCallback(
    (id: string | null) => {
      if (id) setParams({ id }, { replace: true });
      else setParams({}, { replace: true });
    },
    [setParams],
  );

  const requestSelect = (nextId: string) => {
    if (dirty) {
      setPendingSwitchId(nextId);
      return;
    }
    navigateConfig(nextId);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <QueryState query={profile} skeletonRows={8}>
        {(p) => {
          const selected =
            (requestedId && p.configs.find((c) => c.id === requestedId)) ||
            p.configs.find((c) => c.id === p.active_config) ||
            p.configs[0];

          return (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {p.routing !== "rule" && (
                <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
                  <CircleAlertIcon className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {t("proxy.rules.idleTitle", {
                      mode: routingLabel(p.routing),
                    })}
                  </span>
                </div>
              )}

              {selected && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
                  <ConfigSidebar
                    profile={p}
                    selectedId={selected.id}
                    onSelect={requestSelect}
                    dirty={dirty}
                    onCreated={(c) => requestSelect(c.id)}
                    onDeleted={(id) => {
                      if (id === selected.id) {
                        setDirty(false);
                        navigateConfig(null);
                      }
                    }}
                  />
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    {selected.pending_import ? (
                      <div role="alert" className="flex items-start gap-2 p-4 text-sm">
                        <CircleAlertIcon className="size-4 shrink-0 text-amber-600" />
                        {t("proxy.rules.pendingImport")}
                      </div>
                    ) : (
                      <ConfigEditor
                        key={selected.id}
                        profile={p}
                        config={selected}
                        readOnly={isBuiltin(selected)}
                        onDirtyChange={setDirty}
                        onNavigateConfig={(id) => {
                          setDirty(false);
                          navigateConfig(id);
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        }}
      </QueryState>

      <AlertDialog
        open={pendingSwitchId !== null}
        onOpenChange={(open) => !open && setPendingSwitchId(null)}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("proxy.rules.discardTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("proxy.rules.discardBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = pendingSwitchId;
                setPendingSwitchId(null);
                setDirty(false);
                if (target) navigateConfig(target);
              }}
            >
              {t("proxy.rules.discardAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
