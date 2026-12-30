import { useEffect, useMemo, useState, type PointerEvent } from "react";
import { GlassTabs } from "@/components/ui/glass-tab-bar";
import { t } from "@/i18n";
import { formatBytes, formatDuration, formatRate } from "@/lib/format";
import { useSeries } from "@/lib/series";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import { eventLabel, type DashboardHistory, type HistoryFocus } from "../history";
import type { DashboardStatus } from "../types";
import {
  timeline,
  type ChartPoint,
  type Timeline,
} from "./throughput-series";

type UnifiedMetric = "rsrp" | "sinr" | "rsrq" | "delay_ms";
const metrics: readonly UnifiedMetric[] = ["rsrp", "sinr", "rsrq", "delay_ms"];
const units: Record<UnifiedMetric, string> = {
  rsrp: "dBm",
  sinr: "dB",
  rsrq: "dB",
  delay_ms: "ms",
};
const tones: Record<UnifiedMetric, string> = {
  rsrp: "text-[#0EA5E9] dark:text-[#38BDF8]",
  sinr: "text-[#10B981] dark:text-[#34D399]",
  rsrq: "text-[#8B5CF6] dark:text-[#A78BFA]",
  delay_ms: "text-[#FF7A1A] dark:text-[#FF9447]",
};
const metricName = (key: UnifiedMetric) =>
  key === "delay_ms" ? t("dashboardChart.delay") : key.toUpperCase();

const reading = (key: UnifiedMetric, value: number | null) =>
  value == null ? "—" : `${Math.round(value * 10) / 10} ${units[key]}`;

/** The live stream sends a heartbeat every 15 s, even if no counter changed. */
function useExpired(at?: number) {
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!at) return;
    const remaining = Math.max(0, at + 30_000 - Date.now());
    const timer = window.setTimeout(() => setExpired(at), remaining);
    return () => window.clearTimeout(timer);
  }, [at]);
  return expired === at;
}

interface WavePoint extends ChartPoint {
  rsrq: number | null;
}

/**
 * Target ~140 crisp fine bars across the 1000-unit SVG canvas, matching the high-density
 * precision waveform aesthetic (blue upload up, green download down).
 */
const TARGET_SLOTS = 140;

function toWaveSlots(
  series: Timeline,
  archive: boolean,
  rsrqByTime: Map<number, number | null>,
): WavePoint[] {
  const { points, step, start } = series;
  if (!points.length || start <= 0) return [];

  const enriched: WavePoint[] = points.map((p) => ({
    ...p,
    rsrq: rsrqByTime.get(p.t) ?? null,
  }));

  // In live mode, pad left with empty slots so fine bars grow cleanly from the right edge
  // without stretching into thick blocks.
  if (!archive && enriched.length < TARGET_SLOTS) {
    const padCount = TARGET_SLOTS - enriched.length;
    const padded: WavePoint[] = Array.from({ length: padCount }, (_, i) => ({
      t: start - (padCount - i) * step,
      rx: null,
      tx: null,
      sinr: null,
      rsrp: null,
      rsrq: null,
      delay_ms: null,
      events: [],
    }));
    return [...padded, ...enriched];
  }

  // If more than TARGET_SLOTS (e.g. 288 buckets in 24h), downsample gently to keep crisp bar gaps.
  if (enriched.length > TARGET_SLOTS) {
    const size = enriched.length / TARGET_SLOTS;
    return Array.from({ length: TARGET_SLOTS }, (_, i) => {
      const from = Math.floor(i * size);
      const to = Math.max(from + 1, Math.floor((i + 1) * size));
      const slice = enriched.slice(from, to);
      const avg = (key: "rx" | "tx" | "sinr" | "rsrp" | "rsrq" | "delay_ms") => {
        const vals = slice
          .map((p) => p[key])
          .filter((v): v is number => v != null);
        return vals.length
          ? vals.reduce((a, b) => a + b, 0) / vals.length
          : null;
      };
      return {
        t: slice[slice.length - 1]?.t ?? start,
        rx: avg("rx"),
        tx: avg("tx"),
        sinr: avg("sinr"),
        rsrp: avg("rsrp"),
        rsrq: avg("rsrq"),
        delay_ms: avg("delay_ms"),
        events: slice.flatMap((p) => p.events),
      };
    });
  }

  return enriched;
}

/**
 * High-density fine vertical bars using perceptual power scaling (x^0.48) so normal background
 * traffic keeps rich wave texture even after a multi-MB/s burst.
 */
function buildWaveBars(slots: WavePoint[], dir: "tx" | "rx"): string {
  const down = dir === "rx";
  const peak = Math.max(1, ...slots.map((s) => s[dir] ?? 0));
  const pitch = 1000 / Math.max(slots.length, 1);
  const width = Math.min(4.6, pitch * 0.62);
  const baseline = down ? 57.5 : 54.5;
  const maxHeight = down ? 112 : 48;

  let path = "";
  for (let i = 0; i < slots.length; i++) {
    const val = slots[i][dir];
    if (val == null) continue;
    const norm = Math.pow(Math.max(0, val) / peak, 0.48);
    const height = val > 0 ? Math.max(2.5, norm * maxHeight) : 1.5;
    const x = (i + 0.5) * pitch - width / 2;
    path += `M${x.toFixed(2)} ${baseline}h${width.toFixed(2)}v${(down ? height : -height).toFixed(2)}h-${width.toFixed(2)}Z`;
  }
  return path;
}

function buildLine(slots: WavePoint[], metric: UnifiedMetric) {
  const floor =
    metric === "delay_ms"
      ? 0
      : metric === "sinr"
        ? -5
        : metric === "rsrq"
          ? -22
          : -125;
  const ceil =
    metric === "delay_ms"
      ? Math.max(150, ...slots.map((c) => c.delay_ms ?? 0))
      : metric === "sinr"
        ? 35
        : metric === "rsrq"
          ? -3
          : -60;

  let path = "";
  let connected = false;
  const coords: ({ x: number; y: number } | null)[] = [];

  for (let i = 0; i < slots.length; i++) {
    const val = slots[i][metric];
    if (val == null) {
      connected = false;
      coords.push(null);
      continue;
    }
    const x = ((i + 0.5) / slots.length) * 1000;
    const ratio = Math.min(1, Math.max(0, (val - floor) / (ceil - floor)));
    const y = 24 - ratio * 20;
    coords.push({ x, y });
    path += `${connected ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    if (!connected) path += "h0.1";
    connected = true;
  }
  return { path, coords };
}

function WaveformPlot({
  series,
  archive,
  focus,
  empty,
  liveSignal,
  rsrqByTime,
}: {
  series: Timeline;
  archive: boolean;
  focus?: HistoryFocus;
  empty: string;
  liveSignal: { rsrp: number | null; sinr: number | null; rsrq: number | null } | null;
  rsrqByTime: Map<number, number | null>;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [visible, setVisible] = useState<Record<UnifiedMetric, boolean>>({
    rsrp: true,
    sinr: true,
    rsrq: true,
    delay_ms: true,
  });
  const toggleMetric = (key: UnifiedMetric) =>
    setVisible((prev) => ({ ...prev, [key]: !prev[key] }));

  const slots = useMemo(
    () => toWaveSlots(series, archive, rsrqByTime),
    [series, archive, rsrqByTime],
  );
  const txPath = useMemo(() => buildWaveBars(slots, "tx"), [slots]);
  const rxPath = useMemo(() => buildWaveBars(slots, "rx"), [slots]);
  const lines = useMemo(
    () =>
      Object.fromEntries(
        metrics.map((m) => [m, buildLine(slots, m)]),
      ) as Record<UnifiedMetric, ReturnType<typeof buildLine>>,
    [slots],
  );
  const activeMetrics = metrics.filter((m) => visible[m] && lines[m].path);

  if (!slots.length) {
    return (
      <div className="grid h-40 place-items-center text-xs text-muted-foreground">
        {empty}
      </div>
    );
  }

  const hasAny = slots.some((c) => c.rx != null || c.tx != null);
  const last = slots.length - 1;
  const focused =
    focus != null
      ? slots.reduce(
          (best, col, i) =>
            Math.abs(col.t - focus.at * 1000) <
            Math.abs(slots[best].t - focus.at * 1000)
              ? i
              : best,
          0,
        )
      : null;
  const active = cursor ?? focused;
  const readoutIndex = active ?? last;
  const current = slots[readoutIndex];
  const elapsed = (series.step * Math.max(series.points.length - 1, 0)) / 1000;

  const displayMetric = (key: UnifiedMetric) => {
    const val = current[key];
    if (val != null || active != null || archive) return val;
    if (key === "rsrp") return liveSignal?.rsrp ?? null;
    if (key === "sinr") return liveSignal?.sinr ?? null;
    if (key === "rsrq") return liveSignal?.rsrq ?? null;
    return null;
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - box.left) / box.width;
    setCursor(Math.max(0, Math.min(last, Math.floor(ratio * slots.length))));
  };

  const tooltipX = active != null ? ((active + 0.5) / slots.length) * 100 : 50;
  const activeTime = format(current.t, archive ? "MM/dd HH:mm" : "HH:mm:ss");
  const activeEvent = current.events[0];

  return (
    <>
      <div
        role="slider"
        tabIndex={0}
        aria-label={t("dashboardChart.inspect")}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={readoutIndex}
        aria-valuetext={`${activeTime}, ${t("dashboard.hero.down")} ${formatRate(current.rx)}, ${t("dashboard.hero.up")} ${formatRate(current.tx)}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e);
        }}
        onPointerMove={move}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setCursor(null);
        }}
        onPointerCancel={() => setCursor(null)}
        onBlur={() => setCursor(null)}
        onKeyDown={(e) => {
          switch (e.key) {
            case "ArrowLeft":
            case "ArrowDown":
              setCursor(Math.max(0, readoutIndex - 1));
              break;
            case "ArrowRight":
            case "ArrowUp":
              setCursor(Math.min(last, readoutIndex + 1));
              break;
            case "Home":
              setCursor(0);
              break;
            case "End":
              setCursor(last);
              break;
            case "Escape":
              setCursor(null);
              break;
            default:
              return;
          }
          e.preventDefault();
        }}
        className="relative cursor-crosshair touch-pan-y select-none outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
      >
        {/* High-density fine vertical bar bidirectional waveform (Upload blue UP, Download emerald DOWN) */}
        <div className="relative h-[142px] w-full">
          <svg
            aria-hidden
            viewBox="0 0 1000 172"
            preserveAspectRatio="none"
            className="block size-full"
          >
            {/* Subtle dashed horizontal guides */}
            <path
              d="M0 10H1000M0 108H1000M0 164H1000"
              className="stroke-border/55"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
            {/* Crisp center baseline */}
            <path
              d="M0 56H1000"
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
            />
            {/* Upload: vibrant blue rising upward */}
            <path
              d={txPath}
              className="fill-[#1677FF] dark:fill-[#3B82F6]"
            />
            {/* Download: crisp emerald dropping downward */}
            <path
              d={rxPath}
              className="fill-[#16A34A] dark:fill-[#22C55E]"
            />
            {/* Network event markers */}
            {slots.map((p, i) =>
              p.events.length ? (
                <path
                  key={p.t}
                  d={`M${((i + 0.5) * 1000) / slots.length} 0V172`}
                  className="stroke-orange-500"
                  strokeDasharray="3 3"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null,
            )}
          </svg>

          {active != null && (
            <div
              aria-hidden
              style={{ left: `${tooltipX}%` }}
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40"
            />
          )}
        </div>

        {/* Multi-metric trend lines (all 4 shown by default; click pills below to toggle) */}
        {activeMetrics.length > 0 && (
          <div className="relative mt-1 h-7 w-full">
            <svg
              aria-hidden
              viewBox="0 0 1000 28"
              preserveAspectRatio="none"
              className="block size-full overflow-visible"
            >
              {activeMetrics.map((m) => (
                <path
                  key={m}
                  d={lines[m].path}
                  fill="none"
                  className={cn("stroke-current opacity-80", tones[m])}
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {active != null &&
              activeMetrics.map((m) => {
                const coord = lines[m].coords[active];
                if (!coord) return null;
                return (
                  <span
                    key={m}
                    aria-hidden
                    style={{
                      left: `${(coord.x / 1000) * 100}%`,
                      top: `${(coord.y / 28) * 100}%`,
                    }}
                    className={cn(
                      "pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-card",
                      tones[m],
                    )}
                  />
                );
              })}
          </div>
        )}

        {!hasAny && (
          <div className="pointer-events-none absolute inset-x-0 top-[44px] text-center">
            <span className="rounded-full bg-card/90 px-2.5 py-0.5 text-2xs text-muted-foreground">
              {empty}
            </span>
          </div>
        )}

        {/* Hover popover */}
        {active != null && (current.rx != null || current.tx != null) && (
          <div
            aria-hidden
            style={{
              left: `${tooltipX}%`,
              transform: `translateX(-${tooltipX}%)`,
            }}
            className="pointer-events-none absolute top-1 z-20 w-max max-w-[236px] rounded-xl border border-border/80 bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md tabular-nums"
          >
            <div className="font-semibold">{activeTime}</div>
            <div className="mt-1.5 space-y-1">
              <div className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <i className="size-2 rounded-[2px] bg-[#1677FF]" />
                  {t("dashboard.hero.up")}
                </span>
                <span className="font-medium">{formatRate(current.tx)}</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <i className="size-2 rounded-[2px] bg-[#16A34A]" />
                  {t("dashboard.hero.down")}
                </span>
                <span className="font-medium">{formatRate(current.rx)}</span>
              </div>
            </div>
            {(current.rsrp != null ||
              current.sinr != null ||
              current.rsrq != null ||
              current.delay_ms != null) && (
              <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-border/60 pt-1.5 text-2xs text-muted-foreground">
                {current.rsrp != null && (
                  <span>RSRP {reading("rsrp", current.rsrp)}</span>
                )}
                {current.sinr != null && (
                  <span>SINR {reading("sinr", current.sinr)}</span>
                )}
                {current.rsrq != null && (
                  <span>RSRQ {reading("rsrq", current.rsrq)}</span>
                )}
                {current.delay_ms != null && (
                  <span>
                    {t("dashboardChart.delay")}{" "}
                    {reading("delay_ms", current.delay_ms)}
                  </span>
                )}
              </div>
            )}
            {activeEvent && (
              <div className="mt-1 text-2xs text-[#FF7A1A]">
                {eventLabel(activeEvent.kind)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Boundary timestamps */}
      <div className="mt-1 flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
        <span>{format(slots[0].t, archive ? "MM/dd HH:mm" : "HH:mm:ss")}</span>
        <span className="hidden @sm:inline">
          {archive
            ? t("dashboardChart.dayHint", { minutes: series.step / 60_000 })
            : t("dashboardChart.liveHint", { time: formatDuration(elapsed) })}
        </span>
        <span>
          {format(slots[last].t, archive ? "MM/dd HH:mm" : "HH:mm:ss")}
        </span>
      </div>

      {/* 4-metric toggle bar: all 4 enabled by default */}
      <div
        role="group"
        aria-label={t("dashboardChart.metric")}
        className="mt-2.5 grid grid-cols-2 gap-1.5 @md:grid-cols-4"
      >
        {metrics.map((key) => {
          const isOn = visible[key];
          return (
            <button
              type="button"
              key={key}
              aria-pressed={isOn}
              onClick={() => toggleMetric(key)}
              className={cn(
                "flex items-center justify-between gap-1.5 rounded-lg px-2.5 py-1.5 text-2xs transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                isOn
                  ? "bg-muted/75 font-medium text-foreground"
                  : "text-muted-foreground opacity-60",
              )}
            >
              <span className="flex items-center gap-1.5 truncate">
                <i
                  className={cn(
                    "size-1.5 shrink-0 rounded-full bg-current",
                    isOn ? tones[key] : "opacity-35",
                  )}
                />
                {metricName(key)}
              </span>
              <strong className="shrink-0 font-semibold text-foreground tabular-nums">
                {reading(key, displayMetric(key))}
              </strong>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function ThroughputChart({
  s,
  history,
  focus,
  onClearFocus,
  embedded = false,
}: {
  s: DashboardStatus;
  history?: DashboardHistory;
  focus?: HistoryFocus;
  onClearFocus?: () => void;
  embedded?: boolean;
}) {
  const [range, setRange] = useState<"live" | "day">("live");
  const samples = useSeries("rate");
  const signalSamples = useSeries("signal");
  const rsrqByTime = useMemo(
    () => new Map(signalSamples.map((p) => [p.t, p.rsrq] as const)),
    [signalSamples],
  );
  const available =
    history?.clock && history.bucket_s > 0 && history.window_s > 0;
  const day =
    available && (range === "day" || focus != null) ? history : undefined;
  const live = day ? null : samples;
  const series = useMemo(
    () => timeline(live ?? [], history, !!day),
    [live, history, day],
  );
  const online = s.data?.ok && s.data.data.state === "connected";
  const last = live?.at(-1);
  const expired = useExpired(last?.t);
  const latest = online && !expired ? last : null;
  const average = (bytes: number | null) =>
    day && day.traffic_s > 0 && bytes != null ? bytes / day.traffic_s : null;

  const upVal = day ? average(day.tx_bytes) : (latest?.tx ?? null);
  const downVal = day ? average(day.rx_bytes) : (latest?.rx ?? null);

  const traffic = s.traffic?.ok && s.traffic.data.clock ? s.traffic.data : null;
  const totalBytes = day
    ? (day.rx_bytes ?? 0) + (day.tx_bytes ?? 0)
    : traffic
      ? traffic.today.rx + traffic.today.tx
      : null;

  const liveSignal =
    s.modem?.ok && s.modem.data.registered ? s.modem.data.signal : null;

  return (
    <section
      className={cn(
        "@container min-w-0",
        !embedded && "rounded-2xl bg-card p-5 text-card-foreground",
      )}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs tabular-nums">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">
            {t("dashboardChart.title")}
          </h3>
          {totalBytes != null && (
            <span className="text-muted-foreground">
              {day
                ? t("dashboard.console.dayTotal")
                : t("dashboard.console.todayTotal")}{" "}
              <strong className="font-semibold text-foreground">
                {formatBytes(totalBytes)}
              </strong>
            </span>
          )}
          <span className="font-semibold text-[#1677FF] dark:text-[#60A5FA]">
            ↑ {formatRate(upVal)}
          </span>
          <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80]">
            ↓ {formatRate(downVal)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-2xs text-muted-foreground tabular-nums">
          {(series.peakTx != null || series.peakRx != null) && (
            <span className="hidden @xl:inline">
              {t("dashboardChart.peak")} ↑ {formatRate(series.peakTx)} / ↓{" "}
              {formatRate(series.peakRx)}
            </span>
          )}
          {available && (
            <GlassTabs<"live" | "day">
              size="sm"
              aria-label={t("dashboardChart.window")}
              value={day ? "day" : "live"}
              options={[
                { value: "live", label: t("dashboardChart.live") },
                { value: "day", label: t("dashboardChart.day") },
              ]}
              onValueChange={(value) => {
                setRange(value);
                onClearFocus?.();
              }}
            />
          )}
        </div>
      </div>

      {expired && last && (
        <p className="mb-1.5 text-xs text-amber-700 dark:text-amber-400">
          {t("dashboardChart.stale", { time: format(last.t, "MM/dd HH:mm:ss") })}
        </p>
      )}

      <WaveformPlot
        key={day ? (focus ? `${focus.at}-${focus.kind}` : "day") : "live"}
        series={series}
        archive={!!day}
        focus={day ? focus : undefined}
        empty={
          !day && online
            ? t("dashboard.hero.collecting")
            : t("dashboardChart.empty")
        }
        liveSignal={liveSignal}
        rsrqByTime={rsrqByTime}
      />
    </section>
  );
}
