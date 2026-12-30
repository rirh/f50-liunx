import { type Key, t } from "@/i18n";
import { ApiError, f50 } from "@/lib/ubus";
import { useQuery } from "@tanstack/react-query";

/** UTC seconds on the device. Missing buckets are unknown, not downtime. */
export interface HistoryBucket {
  at: number;
  from: number;
  until: number;
  coverage_s: number;
  online_s: number;
  /** Average bytes/s, like the live rate series. */
  rx_bps: number | null;
  tx_bps: number | null;
  rsrp: number | null;
  sinr: number | null;
  delay_ms: number | null;
}

const EVENTS = {
  disconnected: "dashboard.timeline.disconnected",
  reconnected: "dashboard.timeline.reconnected",
  rat_changed: "dashboard.timeline.ratChanged",
  cell_changed: "dashboard.timeline.cellChanged",
  proxy_down: "dashboard.timeline.proxyDown",
  proxy_recovered: "dashboard.timeline.proxyRecovered",
  thermal_alarm: "dashboard.timeline.thermalAlarm",
  thermal_normal: "dashboard.timeline.thermalNormal",
} satisfies Record<string, Key>;

export interface HistoryEvent {
  at: number;
  kind: keyof typeof EVENTS;
}

// A short redial may produce both a disconnect and a reconnect at the same sample time.
export type HistoryFocus = { at: number; kind?: HistoryEvent["kind"] };

export function eventLabel(kind: HistoryEvent["kind"]) {
  return t(EVENTS[kind] ?? "dashboard.timeline.other");
}

export interface DashboardHistory {
  now: number;
  window_s: number;
  bucket_s: number;
  sample_s: number;
  clock: boolean;
  coverage_s: number;
  online_s: number;
  disconnects: number;
  reconnects: number;
  traffic_s: number;
  rx_bytes: number | null;
  tx_bytes: number | null;
  proxy_bytes: number | null;
  proxy_share_pct: number | null;
  paired_s: number;
  paired_rx_tx_bytes: number | null;
  paired_proxy_bytes: number | null;
  slots: HistoryBucket[];
  events: HistoryEvent[];
}

export function historyUnsupported(error: unknown) {
  return (
    error instanceof ApiError &&
    ["unknown-method", "unsupported", "not-found"].includes(error.code)
  );
}

export function historyRestricted(error: unknown) {
  return error instanceof ApiError && error.code === "forbidden";
}

/** Keep the large, slow history out of f50.status and fetch it once for the whole page. */
export function useDashboardHistory() {
  return useQuery<DashboardHistory>({
    queryKey: ["f50.history", "get"],
    queryFn: ({ signal }) =>
      f50<DashboardHistory>("f50.history", "get", {}, { signal }),
    staleTime: 20_000,
    retry: false,
    refetchInterval: ({ state }) => {
      if (historyUnsupported(state.error) || historyRestricted(state.error)) return false;
      if (state.data && (!state.data.clock || !state.data.slots.length)) return 15_000;
      return 60_000;
    },
  });
}
