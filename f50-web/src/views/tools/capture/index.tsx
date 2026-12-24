import { useEffect, useMemo, useRef, useState } from "react";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage, formatBytes } from "@/lib/format";
import { ApiError } from "@/lib/ubus";
import { cn } from "@/lib/utils";
import { getLan, lanKeys } from "@/views/network/lan/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircleIcon,
  CopyIcon,
  DownloadIcon,
  PlayIcon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "@/components/ui/toast";
import {
  type CaptureFlowDetail,
  type CaptureFlowSummary,
  type CaptureStatus,
  captureFlowGet,
  captureFlowReplay,
  captureFlows,
  captureFlowsClear,
  captureKeys,
  captureStart,
  captureStatus,
  captureStop,
} from "./api";
import { CaDialog } from "./ca-dialog";
import { DetailPane } from "./detail-pane";
import { downloadBlob, exportHar } from "./har";
import { SettingsDialog } from "./settings-dialog";

type QuickFilter = "all" | "xhr" | "js" | "css" | "img" | "errors";

const QUICK_FILTERS: QuickFilter[] = ["all", "xhr", "js", "css", "img", "errors"];
const POLL_WAIT_MS = 10_000;
const POLL_LIMIT = 200;
const RETRY_MS = 2000;

const isLoggedOut = (e: unknown) =>
  e instanceof ApiError &&
  (e.code === "unauthorized" || e.code === "forbidden");

function shortType(contentType: string): string {
  if (!contentType) return "—";
  const mime = contentType.split(";")[0].trim().toLowerCase();
  if (mime.includes("json")) return "json";
  if (mime.includes("javascript") || mime.includes("ecmascript")) return "js";
  if (mime === "text/css") return "css";
  if (mime === "text/html") return "html";
  if (mime.includes("xml")) return "xml";
  if (mime.startsWith("image/")) return mime.slice(6);
  if (mime.startsWith("font/")) return mime.slice(5);
  if (mime.startsWith("text/")) return mime.slice(5);
  const slash = mime.indexOf("/");
  return slash >= 0 ? mime.slice(slash + 1) : mime;
}

function matchesQuickFilter(flow: CaptureFlowSummary, qf: QuickFilter): boolean {
  if (qf === "all") return true;
  const ct = (flow.content_type || "").toLowerCase();
  const path = (flow.path || "").toLowerCase();
  switch (qf) {
    case "xhr":
      return (
        ct.includes("json") ||
        ct.includes("xml") ||
        ct.includes("graphql") ||
        ct.includes("x-www-form-urlencoded") ||
        ct.includes("event-stream")
      );
    case "js":
      return (
        ct.includes("javascript") ||
        ct.includes("ecmascript") ||
        path.endsWith(".js") ||
        path.includes(".js?") ||
        path.endsWith(".mjs")
      );
    case "css":
      return (
        ct.includes("text/css") ||
        path.endsWith(".css") ||
        path.includes(".css?")
      );
    case "img":
      return (
        ct.startsWith("image/") ||
        /\.(png|jpe?g|gif|webp|svg|ico|avif)(\?|$)/i.test(path)
      );
    case "errors":
      return flow.state === "error" || flow.status >= 400;
  }
}

function statusClass(flow: CaptureFlowSummary): string {
  if (flow.state === "error") return "text-destructive font-semibold";
  if (flow.state === "pending" || !flow.status) return "text-muted-foreground";
  if (flow.status >= 500) return "text-red-600 dark:text-red-400 font-semibold";
  if (flow.status >= 400) return "text-amber-600 dark:text-amber-400 font-semibold";
  if (flow.status >= 300) return "text-sky-600 dark:text-sky-400";
  return "text-emerald-600 dark:text-emerald-400 font-medium";
}

function methodClass(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "text-sky-600 dark:text-sky-400";
    case "POST":
      return "text-emerald-600 dark:text-emerald-400";
    case "PUT":
    case "PATCH":
      return "text-amber-600 dark:text-amber-400";
    case "DELETE":
      return "text-red-600 dark:text-red-400";
    default:
      return "text-muted-foreground";
  }
}

function mergeFlows(
  prev: CaptureFlowSummary[],
  incoming: CaptureFlowSummary[],
  maxFlows: number,
): CaptureFlowSummary[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<number, CaptureFlowSummary>();
  for (const f of prev) byId.set(f.id, f);
  for (const f of incoming) byId.set(f.id, f);
  const merged = [...byId.values()].sort((a, b) => a.id - b.id);
  const cap = Math.max(50, maxFlows || 500);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export default function CapturePage() {
  const qc = useQueryClient();
  const [flows, setFlows] = useState<CaptureFlowSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const [filterText, setFilterText] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [caOpen, setCaOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: captureKeys.status,
    queryFn: captureStatus,
    refetchInterval: 5000,
  });

  const lanQuery = useQuery({
    queryKey: lanKeys.info,
    queryFn: getLan,
    staleTime: 60_000,
  });

  const status = statusQuery.data;
  const maxFlowsRef = useRef(500);
  useEffect(() => {
    if (status?.max_flows) maxFlowsRef.current = status.max_flows;
  }, [status?.max_flows]);

  // Long-poll loop for captured flows
  useEffect(() => {
    let disposed = false;
    let since = 0;
    let epoch: number | null = null;
    let activeController: AbortController | null = null;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        activeController?.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });

    async function loop() {
      while (!disposed) {
        const controller = new AbortController();
        activeController = controller;
        try {
          const page = await captureFlows(
            since,
            POLL_LIMIT,
            POLL_WAIT_MS,
            controller.signal,
          );
          if (disposed) return;

          if (epoch !== null && page.reset_epoch !== epoch) {
            epoch = page.reset_epoch;
            since = 0;
            qc.removeQueries({ queryKey: ["f50.capture", "flow_get"] });
            setSelectedId(null);
            setFlows(page.flows ?? []);
            since = page.seq ?? 0;
            continue;
          }
          epoch = page.reset_epoch;

          if (page.flows && page.flows.length > 0) {
            setFlows((prev) =>
              mergeFlows(prev, page.flows, maxFlowsRef.current),
            );
          }
          if (typeof page.seq === "number" && page.seq >= since) {
            since = page.seq;
          }
        } catch (e) {
          if (disposed || controller.signal.aborted) return;
          if (isLoggedOut(e)) return;
          await sleep(RETRY_MS);
        }
      }
    }

    void loop();
    return () => {
      disposed = true;
      activeController?.abort();
    };
  }, [qc]);

  const selectedSummary = useMemo(
    () => flows.find((f) => f.id === selectedId) ?? null,
    [flows, selectedId],
  );
  const selectedState = selectedSummary?.state;

  const detailQuery = useQuery({
    queryKey: ["f50.capture", "flow_get", selectedId, selectedState] as const,
    queryFn: () => captureFlowGet(selectedId as number),
    enabled: selectedId !== null,
    staleTime: selectedState === "pending" ? 0 : Infinity,
  });

  const selectedDetail = detailQuery.data;
  const detailLoading = detailQuery.isLoading;
  const detailError = detailQuery.isError
    ? errorMessage(detailQuery.error)
    : null;

  const startMutation = useMutation({
    mutationFn: captureStart,
    onSuccess: (next) => {
      qc.setQueryData(captureKeys.status, next);
      toast.success(t("tools.capture.toast.started"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const stopMutation = useMutation({
    mutationFn: captureStop,
    onSuccess: (next) => {
      qc.setQueryData(captureKeys.status, next);
      toast.success(t("tools.capture.toast.stopped"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const clearMutation = useMutation({
    mutationFn: captureFlowsClear,
    onSuccess: () => {
      qc.removeQueries({ queryKey: ["f50.capture", "flow_get"] });
      setFlows([]);
      setSelectedId(null);
      void qc.invalidateQueries({ queryKey: captureKeys.status });
      toast.success(t("tools.capture.toast.cleared"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const replayMutation = useMutation({
    mutationFn: (id: number) => captureFlowReplay(id),
    onSuccess: (replayed) => {
      if (replayed && typeof replayed.id === "number") {
        setFlows((prev) => mergeFlows(prev, [replayed], maxFlowsRef.current));
        setSelectedId(replayed.id);
      }
      toast.success(t("tools.capture.detail.replayed"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const filteredFlows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return flows.filter((f) => {
      if (!matchesQuickFilter(f, quickFilter)) return false;
      if (!q) return true;
      return (
        f.host.toLowerCase().includes(q) ||
        f.path.toLowerCase().includes(q) ||
        f.url.toLowerCase().includes(q) ||
        f.client_ip.toLowerCase().includes(q) ||
        f.content_type.toLowerCase().includes(q) ||
        f.method.toLowerCase().includes(q) ||
        String(f.status).includes(q)
      );
    });
  }, [flows, filterText, quickFilter]);

  const totalBytes = useMemo(
    () => filteredFlows.reduce((acc, f) => acc + (f.res_size || 0), 0),
    [filteredFlows],
  );

  const handleExportHar = () => {
    if (filteredFlows.length === 0) {
      toast.info(t("tools.capture.toast.harEmpty"));
      return;
    }
    const cachedDetails = new Map<number, CaptureFlowDetail>();
    for (const [, data] of qc.getQueriesData<CaptureFlowDetail>({
      queryKey: ["f50.capture", "flow_get"],
    })) {
      if (data && typeof data.id === "number") {
        cachedDetails.set(data.id, data);
      }
    }
    const har = exportHar(filteredFlows, cachedDetails);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadBlob(har, `f50-capture-${stamp}.har`, "application/json");
    toast.success(t("tools.capture.toast.harExported"));
  };

  const routerIp =
    lanQuery.data?.address ||
    (typeof window !== "undefined" ? window.location.hostname : "192.168.0.1");
  const showExplicitProxy =
    status && (status.mode === "explicit" || status.mode === "both");
  const explicitAddr = showExplicitProxy
    ? `${routerIp}:${status.explicit_port || 8888}`
    : null;

  const isRunning = Boolean(status?.running);
  const toggling = startMutation.isPending || stopMutation.isPending;
  const deviceCount = status?.target_macs?.length ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card/60 px-4 py-2.5">
        <PendingButton
          type="button"
          size="sm"
          variant={isRunning ? "destructive" : "default"}
          pending={toggling}
          onClick={() =>
            isRunning ? stopMutation.mutate() : startMutation.mutate()
          }
        >
          {isRunning ? (
            <>
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-75" />
                <span className="relative inline-flex size-2 rounded-full bg-current" />
              </span>
              <SquareIcon className="size-3" />
              {t("tools.capture.toolbar.stop")}
            </>
          ) : (
            <>
              <PlayIcon className="size-3.5" />
              {t("tools.capture.toolbar.start")}
            </>
          )}
        </PendingButton>

        <PendingButton
          type="button"
          size="sm"
          variant="outline"
          pending={clearMutation.isPending}
          disabled={flows.length === 0}
          onClick={() => clearMutation.mutate()}
        >
          <Trash2Icon className="size-3.5" />
          <span className="hidden sm:inline">
            {t("tools.capture.toolbar.clear")}
          </span>
        </PendingButton>

        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t("tools.capture.toolbar.filterPlaceholder")}
            className="h-8 pr-7 pl-8 text-xs"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText("")}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear filter"
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </div>

        {/* Quick filter pills */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/70 p-0.5">
          {QUICK_FILTERS.map((qf) => {
            const active = quickFilter === qf;
            return (
              <button
                key={qf}
                type="button"
                onClick={() => setQuickFilter(qf)}
                className={cn(
                  "h-7 rounded-md px-2.5 text-xs font-medium transition-colors",
                  active
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(`tools.capture.filter.${qf}`)}
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2Icon className="size-3.5" />
            <span className="hidden md:inline">
              {t("tools.capture.toolbar.settings")}
            </span>
            {status && (
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                {deviceCount > 0
                  ? t("tools.capture.toolbar.deviceCount", {
                      count: deviceCount,
                    })
                  : t(`tools.capture.mode.${status.mode}`)}
              </Badge>
            )}
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setCaOpen(true)}
            className="relative"
          >
            <ShieldCheckIcon className="size-3.5" />
            <span className="hidden md:inline">
              {t("tools.capture.toolbar.ca")}
            </span>
            {status && !status.ca_ready && (
              <span className="size-1.5 rounded-full bg-amber-500" />
            )}
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleExportHar}
            disabled={filteredFlows.length === 0}
          >
            <DownloadIcon className="size-3.5" />
            <span className="hidden lg:inline">
              {t("tools.capture.toolbar.exportHar")}
            </span>
          </Button>
        </div>
      </div>

      {/* Status bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/20 px-4 py-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <span
            className={cn(
              "size-2 rounded-full",
              isRunning ? "bg-emerald-500" : "bg-muted-foreground/40",
            )}
          />
          {isRunning
            ? t("tools.capture.statusBar.running")
            : t("tools.capture.statusBar.stopped")}
        </span>

        {status && (
          <Badge variant="outline" className="h-4.5 px-1.5 text-[11px]">
            {t(`tools.capture.mode.${status.mode}`)}
          </Badge>
        )}

        {explicitAddr && (
          <button
            type="button"
            onClick={() =>
              void copyText(explicitAddr).then(
                () => toast.success(t("tools.capture.statusBar.copiedProxy")),
                () => toast.error(t("tools.capture.detail.copyFailed")),
              )
            }
            className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted/80"
          >
            <span className="text-muted-foreground">
              {t("tools.capture.statusBar.explicitProxy")}:
            </span>
            <span>{explicitAddr}</span>
            <CopyIcon className="size-3 text-muted-foreground" />
          </button>
        )}

        {status?.mitm_https && (
          <span className="text-[11px]">
            {t("tools.capture.statusBar.mitmOn")}
          </span>
        )}
        {status?.block_quic && (
          <span className="text-[11px]">
            {t("tools.capture.statusBar.quicBlocked")}
          </span>
        )}
        {status?.running && (status.proxy_chained || status.use_proxy) && (
          <span className="text-[11px]">
            {status.proxy_chained === undefined
              ? t("tools.capture.statusBar.proxyChainUnknown")
              : status.proxy_chained
                ? t("tools.capture.statusBar.proxyChained")
                : t("tools.capture.statusBar.proxyNotChained")}
          </span>
        )}

        <div className="ml-auto flex items-center gap-3 tabular-nums">
          <span>
            {filteredFlows.length !== flows.length
              ? t("tools.capture.statusBar.flows", {
                  shown: filteredFlows.length,
                  total: flows.length,
                })
              : t("tools.capture.statusBar.flowsAll", {
                  total: flows.length,
                })}
          </span>
          <span>
            {t("tools.capture.statusBar.totalSize", {
              size: formatBytes(totalBytes),
            })}
          </span>
        </div>
      </div>

      {status?.error && (
        <div className="flex items-center gap-2 border-b border-destructive/20 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          <AlertCircleIcon className="size-3.5 shrink-0" />
          <span className="truncate">{status.error}</span>
        </div>
      )}

      {/* Split pane: request table + detail inspector */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <div className="min-h-0 flex-1 overflow-auto">
          {filteredFlows.length === 0 ? (
            <div className="flex h-full min-h-48 items-center justify-center px-6 text-center text-sm text-muted-foreground">
              {flows.length > 0
                ? t("tools.capture.table.emptyFiltered")
                : isRunning
                  ? t("tools.capture.table.emptyRunning")
                  : t("tools.capture.table.emptyStopped")}
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-border bg-muted/80 backdrop-blur-xs">
                <tr className="text-[11px] font-medium text-muted-foreground">
                  <th className="w-16 px-2.5 py-1.5">
                    {t("tools.capture.table.status")}
                  </th>
                  <th className="w-16 px-2 py-1.5">
                    {t("tools.capture.table.method")}
                  </th>
                  <th className="w-44 px-2 py-1.5">
                    {t("tools.capture.table.host")}
                  </th>
                  <th className="px-2 py-1.5">
                    {t("tools.capture.table.path")}
                  </th>
                  <th className="hidden w-28 px-2 py-1.5 md:table-cell">
                    {t("tools.capture.table.clientIp")}
                  </th>
                  <th className="hidden w-20 px-2 py-1.5 sm:table-cell">
                    {t("tools.capture.table.type")}
                  </th>
                  <th className="w-20 px-2 py-1.5 text-right">
                    {t("tools.capture.table.size")}
                  </th>
                  <th className="w-18 px-2.5 py-1.5 text-right">
                    {t("tools.capture.table.time")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 font-mono">
                {filteredFlows.map((flow) => {
                  const selected = flow.id === selectedId;
                  return (
                    <tr
                      key={flow.id}
                      onClick={() => setSelectedId(flow.id)}
                      className={cn(
                        "cursor-pointer transition-colors hover:bg-muted/50",
                        selected && "bg-primary/10 hover:bg-primary/15",
                        flow.state === "error" && "bg-destructive/5",
                      )}
                    >
                      <td
                        className={cn(
                          "px-2.5 py-1.5 whitespace-nowrap tabular-nums",
                          statusClass(flow),
                        )}
                      >
                        {flow.state === "error"
                          ? t("tools.capture.table.error")
                          : flow.state === "pending"
                            ? "…"
                            : flow.status || "—"}
                      </td>
                      <td
                        className={cn(
                          "px-2 py-1.5 font-semibold whitespace-nowrap",
                          methodClass(flow.method),
                        )}
                      >
                        {flow.method}
                      </td>
                      <td
                        className="max-w-44 truncate px-2 py-1.5 text-foreground"
                        title={flow.host}
                      >
                        {flow.host}
                      </td>
                      <td
                        className="max-w-xs truncate px-2 py-1.5 text-muted-foreground"
                        title={flow.url}
                      >
                        {flow.path || "/"}
                      </td>
                      <td className="hidden px-2 py-1.5 whitespace-nowrap text-muted-foreground tabular-nums md:table-cell">
                        {flow.client_ip || "—"}
                      </td>
                      <td className="hidden px-2 py-1.5 whitespace-nowrap text-muted-foreground sm:table-cell">
                        {shortType(flow.content_type)}
                      </td>
                      <td className="px-2 py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                        {flow.state === "pending"
                          ? "—"
                          : formatBytes(flow.res_size)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                        {flow.state === "pending"
                          ? "…"
                          : `${flow.duration_ms} ms`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {selectedSummary && (
          <div className="flex h-[52%] min-h-0 shrink-0 flex-col border-t border-border lg:h-auto lg:w-[48%] lg:border-t-0 lg:border-l">
            <DetailPane
              summary={selectedSummary}
              detail={selectedDetail}
              loading={detailLoading}
              error={detailError}
              replaying={replayMutation.isPending}
              onReplay={(id) => replayMutation.mutate(id)}
              onClose={() => setSelectedId(null)}
            />
          </div>
        )}
      </div>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        status={status}
        onSaved={(next: CaptureStatus) => {
          qc.setQueryData(captureKeys.status, next);
        }}
      />

      <CaDialog
        open={caOpen}
        onOpenChange={setCaOpen}
        caReady={Boolean(status?.ca_ready)}
      />
    </div>
  );
}
