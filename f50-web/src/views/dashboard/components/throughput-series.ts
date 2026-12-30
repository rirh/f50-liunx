import type { RatePoint } from "@/lib/series";
import type { DashboardHistory, HistoryEvent } from "../history";

export interface ChartPoint extends RatePoint {
  events: HistoryEvent[];
}

export interface Timeline {
  points: ChartPoint[];
  peakRx: number | null;
  peakTx: number | null;
  step: number;
  start: number;
}

/** Match the status topic's period. Keep the x-axis stable through short gaps. */
const LIVE_STEP = 3000;
const MIN_SPAN = 60_000;
const MAX_SPAN = 15 * MIN_SPAN;

export function timeline(
  live: RatePoint[],
  history: DashboardHistory | undefined,
  archive: boolean,
): Timeline {
  const day = archive ? history : undefined;
  const step = day ? day.bucket_s * 1000 : LIVE_STEP;
  const end = day ? day.now * 1000 : (live.at(-1)?.t ?? 0);
  const span = day
    ? day.window_s * 1000
    : Math.min(MAX_SPAN, Math.max(MIN_SPAN, end - (live[0]?.t ?? end)));
  // History slots are aligned to wall time, including the two partial edge buckets.
  // Live slots count backwards from the latest reading, tolerating small timing jitter.
  const last = day ? (Math.ceil(end / step) - 1) * step : end;
  const start = day
    ? Math.floor((end - span) / step) * step
    : end - Math.ceil(span / step) * step;
  const points = Array.from(
    { length: 1 + (last - start) / step },
    (_, i): ChartPoint => ({
      t: start + i * step,
      rx: null,
      tx: null,
      sinr: null,
      rsrp: null,
      delay_ms: null,
      events: [],
    }),
  );
  if (day) {
    for (const b of day.slots) {
      const p = points[(b.at * 1000 - start) / step];
      if (!p) continue;
      p.rx = b.rx_bps;
      p.tx = b.tx_bps;
      p.sinr = b.sinr;
      p.rsrp = b.rsrp;
      p.delay_ms = b.delay_ms;
    }
  } else {
    for (const sample of live) {
      const p = points[Math.round((sample.t - start) / step)];
      if (p) Object.assign(p, sample);
    }
  }
  for (const event of history?.events ?? []) {
    const time = event.at * 1000;
    if (time < end - span || time > end) continue;
    const offset = (time - start) / step;
    // An event exactly on the right edge belongs to the last visible interval.
    const index = day ? Math.min(points.length - 1, Math.floor(offset)) : Math.round(offset);
    points[index]?.events.push(event);
  }
  let peakRx: number | null = null;
  let peakTx: number | null = null;
  for (const p of points) {
    if (p.rx != null) peakRx = Math.max(peakRx ?? 0, p.rx);
    if (p.tx != null) peakTx = Math.max(peakTx ?? 0, p.tx);
  }
  return { points, peakRx, peakTx, step, start };
}

export type Metric = "sinr" | "rsrp" | "delay_ms";

/** One SVG path per direction so the day view doesn't create hundreds of DOM nodes. */
export function bars(series: Timeline, dir: "rx" | "tx"): string {
  const { points, peakRx, peakTx } = series;
  const down = dir === "rx";
  const peak = down ? peakRx : peakTx;
  const pitch = 1000 / Math.max(points.length, 1);
  // Crisp thin bars with tight spacing for a high-density telemetry waveform.
  const width = Math.min(7.5, Math.max(1.8, pitch * 0.66));
  const zero = down ? 72 : 68;
  let path = "";
  for (const [i, point] of points.entries()) {
    const value = point[dir];
    if (value == null) continue;
    const height = Math.max(1.5, (value / (peak || 1)) * (down ? 94 : 58));
    const x = (i + 0.5) * pitch - width / 2;
    path += `M${x.toFixed(2)} ${zero}h${width.toFixed(2)}v${(down ? height : -height).toFixed(2)}h-${width.toFixed(2)}Z`;
  }
  return path;
}

/** The lower trace uses its own units. A missing sample always starts a new subpath. */
export function trace(points: ChartPoint[], metric: Metric): string {
  const delays = metric === "delay_ms";
  const floor = delays ? 0 : metric === "sinr" ? -10 : -130;
  const ceil = delays
    ? Math.max(100, ...points.map((p) => p.delay_ms ?? 0))
    : metric === "sinr" ? 35 : -60;
  let path = "";
  let connected = false;
  for (const [i, point] of points.entries()) {
    const value = point[metric];
    if (value == null) {
      connected = false;
      continue;
    }
    const x = ((i + 0.5) * 1000) / points.length;
    const ratio = Math.min(1, Math.max(0, (value - floor) / (ceil - floor)));
    const y = 232 - 51 * ratio;
    path += `${connected ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
    if (!connected) path += "h0.01";
    connected = true;
  }
  return path;
}
