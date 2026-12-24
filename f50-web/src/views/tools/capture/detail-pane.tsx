import { useMemo, useState } from "react";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage, formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import {
  AlertTriangleIcon,
  CopyIcon,
  RotateCwIcon,
  SearchIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { toast } from "@/components/ui/toast";
import type { CaptureFlowDetail, CaptureFlowSummary } from "./api";
import { buildCurl, decodeBody } from "./har";

interface DetailPaneProps {
  summary: CaptureFlowSummary;
  detail: CaptureFlowDetail | undefined;
  loading: boolean;
  error: string | null;
  replaying: boolean;
  onReplay: (id: number) => void;
  onClose: () => void;
}

type BodyViewMode = "preview" | "raw" | "hex";

function statusTone(summary: CaptureFlowSummary): string {
  if (summary.state === "error") {
    return "bg-destructive/15 text-destructive";
  }
  if (summary.state === "pending" || !summary.status) {
    return "bg-muted text-muted-foreground";
  }
  if (summary.status >= 500) return "bg-red-500/15 text-red-600 dark:text-red-400";
  if (summary.status >= 400) return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  if (summary.status >= 300) return "bg-sky-500/15 text-sky-600 dark:text-sky-400";
  return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
}

function formatStartedAt(ts: number): string {
  if (!ts) return "—";
  const ms = ts > 1e12 ? ts : ts * 1000;
  return format(new Date(ms), "yyyy-MM-dd HH:mm:ss.SSS");
}

function findHeader(headers: [string, string][], name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of headers) {
    if (k.toLowerCase() === lower) return v;
  }
  return "";
}

function BodyViewer({
  b64,
  contentType,
  truncated,
  decodedNotice,
  size,
  allowPreview,
}: {
  b64: string;
  contentType: string;
  truncated: boolean;
  decodedNotice?: boolean;
  size: number;
  allowPreview?: boolean;
}) {
  const decoded = useMemo(
    () => decodeBody(b64, contentType),
    [b64, contentType],
  );

  const defaultMode: BodyViewMode = decoded.isBinary
    ? decoded.imageDataUrl && allowPreview
      ? "preview"
      : "hex"
    : decoded.json || (decoded.imageDataUrl && allowPreview)
      ? "preview"
      : "raw";

  const [mode, setMode] = useState<BodyViewMode>(defaultMode);

  if (!b64 || decoded.bytes.length === 0) {
    return (
      <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
        {t("tools.capture.detail.body.empty")}
      </div>
    );
  }

  const copyPayload = () => {
    const text =
      mode === "hex"
        ? decoded.hex
        : mode === "preview" && decoded.json
          ? decoded.json
          : (decoded.text ?? decoded.hex);
    void copyText(text).then(
      () => toast.success(t("tools.capture.detail.copiedBody")),
      () => toast.error(t("tools.capture.detail.copyFailed")),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 rounded-lg bg-muted p-0.5">
          {(allowPreview || decoded.json) && (
            <button
              type="button"
              onClick={() => setMode("preview")}
              className={cn(
                "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                mode === "preview"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {allowPreview
                ? t("tools.capture.detail.body.preview")
                : t("tools.capture.detail.body.pretty")}
            </button>
          )}
          {!decoded.isBinary && (
            <button
              type="button"
              onClick={() => setMode("raw")}
              className={cn(
                "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                mode === "raw"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("tools.capture.detail.body.raw")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMode("hex")}
            className={cn(
              "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
              mode === "hex"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("tools.capture.detail.body.hex")}
          </button>
        </div>

        <Button type="button" variant="ghost" size="xs" onClick={copyPayload}>
          <CopyIcon className="size-3" />
          {t("tools.capture.detail.body.copy")}
        </Button>
      </div>

      {truncated && (
        <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangleIcon className="size-3.5 shrink-0" />
          <span>{t("tools.capture.detail.body.truncated")}</span>
        </div>
      )}

      {decodedNotice && (
        <div className="rounded-lg bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
          {t("tools.capture.detail.body.decoded")}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-muted/30 p-3">
        {mode === "preview" && decoded.imageDataUrl ? (
          <div className="flex items-center justify-center p-2">
            <img
              src={decoded.imageDataUrl}
              alt="Response preview"
              className="max-h-96 max-w-full rounded border border-border object-contain"
            />
          </div>
        ) : mode === "preview" && decoded.json ? (
          <pre className="font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground">
            {decoded.json}
          </pre>
        ) : mode === "raw" && decoded.text !== null ? (
          <pre className="font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground">
            {decoded.text}
          </pre>
        ) : mode === "hex" ? (
          <pre className="font-mono text-[11px] leading-relaxed whitespace-pre text-foreground">
            {decoded.hex}
          </pre>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t("tools.capture.detail.body.binaryNotice", {
              size: formatBytes(size || decoded.bytes.length),
            })}
          </p>
        )}
      </div>
    </div>
  );
}

function HeaderSection({
  title,
  headers,
  filter,
}: {
  title: string;
  headers: [string, string][];
  filter: string;
}) {
  const q = filter.trim().toLowerCase();
  const visible = q
    ? headers.filter(
        ([k, v]) =>
          k.toLowerCase().includes(q) || v.toLowerCase().includes(q),
      )
    : headers;

  const copyAll = () => {
    const text = visible.map(([k, v]) => `${k}: ${v}`).join("\n");
    void copyText(text).then(
      () => toast.success(t("tools.capture.detail.copiedHeaders")),
      () => toast.error(t("tools.capture.detail.copyFailed")),
    );
  };

  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground">
          {title}{" "}
          <span className="font-normal text-muted-foreground">
            ({visible.length})
          </span>
        </h4>
        {visible.length > 0 && (
          <Button type="button" variant="ghost" size="xs" onClick={copyAll}>
            <CopyIcon className="size-3" />
            {t("tools.capture.detail.headers.copyAll")}
          </Button>
        )}
      </div>
      {visible.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("tools.capture.detail.headers.empty")}
        </p>
      ) : (
        <dl className="divide-y divide-border/60 rounded-xl border border-border bg-muted/25 font-mono text-xs">
          {visible.map(([k, v], i) => (
            <div
              key={`${k}-${i}`}
              className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5"
            >
              <dt className="break-all font-medium text-muted-foreground">
                {k}
              </dt>
              <dd className="break-all text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function DetailPane({
  summary,
  detail,
  loading,
  error,
  replaying,
  onReplay,
  onClose,
}: DetailPaneProps) {
  const [headerFilter, setHeaderFilter] = useState("");
  const active = detail ?? summary;

  const handleCopyCurl = () => {
    if (!detail) return;
    void copyText(buildCurl(detail)).then(
      () => toast.success(t("tools.capture.detail.copiedCurl")),
      () => toast.error(t("tools.capture.detail.copyFailed")),
    );
  };

  const handleCopyUrl = () => {
    void copyText(active.url).then(
      () => toast.success(t("tools.capture.detail.copiedUrl")),
      () => toast.error(t("tools.capture.detail.copyFailed")),
    );
  };

  const reqContentType = detail
    ? findHeader(detail.req_headers, "content-type")
    : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {/* Header bar */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Badge variant="outline" className="font-mono text-[11px] font-semibold">
          {active.method}
        </Badge>
        <Badge
          variant="ghost"
          className={cn("font-mono text-[11px] tabular-nums", statusTone(active))}
        >
          {active.state === "error"
            ? t("tools.capture.table.error")
            : active.state === "pending"
              ? t("tools.capture.table.pending")
              : active.status || "—"}
        </Badge>
        <button
          type="button"
          onClick={handleCopyUrl}
          title={active.url}
          className="min-w-0 flex-1 truncate text-left font-mono text-xs text-foreground hover:underline"
        >
          {active.url}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <PendingButton
            type="button"
            variant="ghost"
            size="xs"
            pending={replaying}
            onClick={() => onReplay(active.id)}
            title={t("tools.capture.detail.replay")}
          >
            <RotateCwIcon className="size-3.5" />
            <span className="hidden sm:inline">
              {t("tools.capture.detail.replay")}
            </span>
          </PendingButton>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!detail}
            onClick={handleCopyCurl}
            title={t("tools.capture.detail.copyCurl")}
          >
            <TerminalIcon className="size-3.5" />
            <span className="hidden sm:inline">
              {t("tools.capture.detail.copyCurl")}
            </span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label={t("tools.capture.detail.close")}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Body tabs */}
      <Tabs
        defaultValue="headers"
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="border-b border-border px-3">
          <TabsList variant="line" className="h-9 gap-2">
            <TabsTrigger value="headers" className="flex-none px-2 text-xs">
              {t("tools.capture.detail.tabs.headers")}
            </TabsTrigger>
            <TabsTrigger value="payload" className="flex-none px-2 text-xs">
              {t("tools.capture.detail.tabs.payload")}
            </TabsTrigger>
            <TabsTrigger value="response" className="flex-none px-2 text-xs">
              {t("tools.capture.detail.tabs.response")}
            </TabsTrigger>
            <TabsTrigger value="timing" className="flex-none px-2 text-xs">
              {t("tools.capture.detail.tabs.timing")}
            </TabsTrigger>
          </TabsList>
        </div>

        {loading && !detail ? (
          <div className="flex flex-1 flex-col gap-3 p-4">
            <p className="text-xs text-muted-foreground">
              {t("tools.capture.detail.loading")}
            </p>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : error && !detail ? (
          <div className="p-4">
            <p className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMessage(new Error(error))}
            </p>
          </div>
        ) : (
          <>
            <TabsContent
              value="headers"
              className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3"
            >
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={headerFilter}
                  onChange={(e) => setHeaderFilter(e.target.value)}
                  placeholder={t("tools.capture.detail.headers.filterPlaceholder")}
                  className="h-7 pl-8 text-xs"
                />
              </div>

              <section className="flex flex-col gap-1.5">
                <h4 className="text-xs font-semibold text-foreground">
                  {t("tools.capture.detail.headers.general")}
                </h4>
                <dl className="divide-y divide-border/60 rounded-xl border border-border bg-muted/25 font-mono text-xs">
                  <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground">
                      {t("tools.capture.detail.headers.requestUrl")}
                    </dt>
                    <dd className="break-all text-foreground">{active.url}</dd>
                  </div>
                  <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground">
                      {t("tools.capture.detail.headers.requestMethod")}
                    </dt>
                    <dd className="text-foreground">{active.method}</dd>
                  </div>
                  <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground">
                      {t("tools.capture.detail.headers.statusCode")}
                    </dt>
                    <dd className="text-foreground">
                      {active.status || active.state}
                    </dd>
                  </div>
                  <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground">
                      {t("tools.capture.detail.headers.protocol")}
                    </dt>
                    <dd className="text-foreground">
                      {active.protocol || "—"}
                    </dd>
                  </div>
                  <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                    <dt className="text-muted-foreground">
                      {t("tools.capture.detail.headers.clientIp")}
                    </dt>
                    <dd className="text-foreground">
                      {active.client_ip || "—"}
                    </dd>
                  </div>
                  {detail?.tls_sni && (
                    <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                      <dt className="text-muted-foreground">
                        {t("tools.capture.detail.headers.tlsSni")}
                      </dt>
                      <dd className="text-foreground">{detail.tls_sni}</dd>
                    </div>
                  )}
                  {detail?.tls_alpn && (
                    <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                      <dt className="text-muted-foreground">
                        {t("tools.capture.detail.headers.tlsAlpn")}
                      </dt>
                      <dd className="text-foreground">{detail.tls_alpn}</dd>
                    </div>
                  )}
                  {active.error && (
                    <div className="grid grid-cols-[minmax(8rem,32%)_minmax(0,1fr)] gap-2 px-2.5 py-1.5">
                      <dt className="text-destructive">
                        {t("tools.capture.detail.headers.error")}
                      </dt>
                      <dd className="break-all text-destructive">
                        {active.error}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              <HeaderSection
                title={t("tools.capture.detail.headers.responseHeaders")}
                headers={detail?.res_headers ?? []}
                filter={headerFilter}
              />

              <HeaderSection
                title={t("tools.capture.detail.headers.requestHeaders")}
                headers={detail?.req_headers ?? []}
                filter={headerFilter}
              />
            </TabsContent>

            <TabsContent
              value="payload"
              className="flex min-h-0 flex-1 flex-col p-3"
            >
              <BodyViewer
                key={`req-${active.id}-${detail?.req_body_b64?.length ?? 0}`}
                b64={detail?.req_body_b64 ?? ""}
                contentType={reqContentType}
                truncated={detail?.req_body_truncated ?? false}
                size={active.req_size}
              />
            </TabsContent>

            <TabsContent
              value="response"
              className="flex min-h-0 flex-1 flex-col p-3"
            >
              <BodyViewer
                key={`res-${active.id}-${detail?.res_body_b64?.length ?? 0}`}
                b64={detail?.res_body_b64 ?? ""}
                contentType={active.content_type}
                truncated={detail?.res_body_truncated ?? false}
                decodedNotice={detail?.res_body_decoded}
                size={active.res_size}
                allowPreview
              />
            </TabsContent>

            <TabsContent
              value="timing"
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
            >
              <dl className="divide-y divide-border/60 rounded-xl border border-border bg-muted/25 font-mono text-xs">
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.startedAt")}
                  </dt>
                  <dd className="tabular-nums text-foreground">
                    {formatStartedAt(active.started_at)}
                  </dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.duration")}
                  </dt>
                  <dd className="tabular-nums text-foreground">
                    {active.state === "pending"
                      ? t("tools.capture.table.pending")
                      : `${active.duration_ms} ms`}
                  </dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.reqSize")}
                  </dt>
                  <dd className="tabular-nums text-foreground">
                    {formatBytes(active.req_size)}
                  </dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.resSize")}
                  </dt>
                  <dd className="tabular-nums text-foreground">
                    {formatBytes(active.res_size)}
                  </dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.scheme")}
                  </dt>
                  <dd className="text-foreground">
                    {active.scheme || "—"} ({active.protocol || "—"})
                  </dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.state")}
                  </dt>
                  <dd className="text-foreground">{active.state}</dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.tlsSni")}
                  </dt>
                  <dd className="text-foreground">{detail?.tls_sni || "—"}</dd>
                </div>
                <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">
                    {t("tools.capture.detail.timing.tlsAlpn")}
                  </dt>
                  <dd className="text-foreground">{detail?.tls_alpn || "—"}</dd>
                </div>
                {active.error && (
                  <div className="grid grid-cols-[minmax(8rem,35%)_minmax(0,1fr)] gap-2 px-3 py-2">
                    <dt className="text-destructive">
                      {t("tools.capture.detail.timing.error")}
                    </dt>
                    <dd className="break-all text-destructive">
                      {active.error}
                    </dd>
                  </div>
                )}
              </dl>
            </TabsContent>
          </>
        )}
      </Tabs>
    </div>
  );
}
