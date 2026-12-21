/**
 * The proxy's speed, from the deltas of `status` (`up` / `down` are bytes since the start): the last 61 samples,
 * kept while the console is open so every proxy page starts with what was already seen. Recorded by
 * `useProxyStatus` whichever way a status arrived (pushed on the `proxy` topic or polled).
 */
import { useSyncExternalStore } from "react";
import type { ProxyStatus } from "../types";

export type Rate = { t: number; up: number; down: number };

const KEEP = 61;
let rates: Rate[] = [];
// The health watcher probes about once a minute. Keep observed changes, not
// a second network probe for each refresh of the traffic page.
let delays: { at: number; ms: number }[] = [];
let prev: {
  up: number;
  down: number;
  at: number;
  since: number | null;
  node: string | undefined;
} | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

/** One status reading, taken at `at` (ms). The same reading seen twice counts once. */
export function recordStatus(s: ProxyStatus, at: number) {
  if (s.state !== "running") {
    if (prev || rates.length) {
      prev = null;
      rates = [];
      delays = [];
      emit();
    }
    return;
  }
  const last = prev;
  if (last && last.at >= at) return;
  const node = s.node?.id;
  const reset =
    !last ||
    last.node !== node ||
    last.since !== s.since ||
    s.up < last.up ||
    s.down < last.down;
  if (!reset && at - last.at < 500) return;
  prev = { up: s.up, down: s.down, at, since: s.since, node };
  if (reset) {
    rates = [];
    delays = [];
  }
  const ms = s.health?.node_ok ? s.health.delay_ms : undefined;
  const latest = delays.at(-1);
  if (ms && (!latest || ms !== latest.ms || at - latest.at >= 60_000))
    delays = [...delays, { at, ms }].slice(-10);
  if (!last || reset) {
    emit();
    return;
  }
  const dt = (at - last.at) / 1000;
  rates = [
    ...rates,
    { t: at, up: (s.up - last.up) / dt, down: (s.down - last.down) / dt },
  ].slice(-KEEP);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useDelayHistory() {
  return useSyncExternalStore(subscribe, () => delays, () => delays);
}

export function useRates(): Rate[] {
  return useSyncExternalStore(
    subscribe,
    () => rates,
    () => rates,
  );
}
