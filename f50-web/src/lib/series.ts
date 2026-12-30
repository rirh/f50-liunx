/**
 * Short histories of live figures, for the charts: CPU and memory share and temperature, the signal, the data rate.
 *
 * They are recorded from the query cache (see `components/providers/live-provider.tsx`), so a reading counts the same
 * whether it was pushed over `f50.live` or polled, and every page that shows a chart starts with what was already
 * seen. Each series keeps its last {@link KEEP} points; components read them with {@link useSeries}.
 */
import { useSyncExternalStore } from "react";

/** About fifteen minutes of 3 s readings. */
export const KEEP = 300;

export interface SystemPoint {
  t: number;
  /** Busy share since the previous reading, %. */
  cpu: number | null;
  mem: number | null;
  temp: number | null;
}

export interface SignalPoint {
  t: number;
  rsrp: number | null;
  rsrq: number | null;
  sinr: number | null;
}

export interface RatePoint {
  t: number;
  /** Cellular bytes per second. A reconnect or a missed interval breaks the series. */
  rx: number | null;
  tx: number | null;
  /** Values observed at the same dashboard update. */
  rsrp: number | null;
  sinr: number | null;
  delay_ms: number | null;
}

interface Series {
  system: SystemPoint[];
  signal: SignalPoint[];
  rate: RatePoint[];
}

type Name = keyof Series;

const STORAGE_KEY = "f50-series-v1";
/** Discard cached samples older than 20 minutes on reload. */
const MAX_AGE_MS = 20 * 60_000;

function loadSeries(): Series {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { system: [], signal: [], rate: [] };
    const parsed = JSON.parse(raw) as Partial<Series>;
    const cutoff = Date.now() - MAX_AGE_MS;
    const clean = <T extends { t: number }>(list: unknown): T[] =>
      Array.isArray(list)
        ? (list as T[])
            .filter((p) => p && typeof p.t === "number" && p.t >= cutoff)
            .slice(-KEEP)
        : [];
    return {
      system: clean<SystemPoint>(parsed.system),
      signal: clean<SignalPoint>(parsed.signal),
      rate: clean<RatePoint>(parsed.rate),
    };
  } catch {
    return { system: [], signal: [], rate: [] };
  }
}

function saveSeries(next: Series) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable or quota exceeded: fall back to memory only
  }
}

let state: Series = loadSeries();
const listeners = new Set<() => void>();

export function append<N extends Name>(name: N, point: Series[N][number]) {
  const list = state[name] as Series[N][number][];
  const last = list.at(-1);
  // the same reading seen twice (a push and a poll that crossed) is kept once
  if (last && last.t === point.t) return;
  state = { ...state, [name]: [...list, point].slice(-KEEP) };
  saveSeries(state);
  for (const l of listeners) l();
}

/** Forgets everything (a logout, another device). */
export function resetSeries() {
  state = { system: [], signal: [], rate: [] };
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSeries<N extends Name>(name: N): Series[N] {
  return useSyncExternalStore(
    subscribe,
    () => state[name],
    () => state[name],
  );
}
