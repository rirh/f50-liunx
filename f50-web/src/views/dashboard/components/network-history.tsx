import { useMemo, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { formatBytes, formatDuration, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, HistoryIcon, InfoIcon, RefreshCwIcon } from "lucide-react";
import {
  type DashboardHistory,
  type HistoryEvent,
  type HistoryFocus,
  eventLabel,
  historyRestricted,
  historyUnsupported,
} from "../history";

const PREVIEW = 3;
const HOURS = 24;
const tone = {
  online: "bg-emerald-500",
  partial: "bg-amber-500",
  offline: "bg-destructive",
  gap: "bg-muted-foreground/15",
};

function eventTone(kind: HistoryEvent["kind"]) {
  switch (kind) {
    case "disconnected":
    case "proxy_down":
    case "thermal_alarm":
      return "bg-destructive";
    case "reconnected":
    case "proxy_recovered":
    case "thermal_normal":
      return "bg-emerald-500";
    default:
      return "bg-sky-500";
  }
}

const shortTime = (sec: number) => formatTime(sec).slice(11, 16);
const stamp = (sec: number) => formatTime(sec).slice(5);
const pct = (ratio: number) =>
  ratio >= 1 ? "100%" : ratio > 0.9999 ? ">99.99%" : `${(ratio * 100).toFixed(2)}%`;

/** Split a five-minute bucket at the rolling hour boundary. Missing time stays unknown. */
function byHour(h: DashboardHistory) {
  const start = h.now - h.window_s;
  const step = h.window_s / HOURS;
  const groups = Array.from({ length: HOURS }, (_, i) => ({
    start: start + step * i,
    end: Math.min(h.now, start + step * (i + 1)),
    covered: 0,
    online: 0,
    at: 0,
    drop: 0,
  }));
  for (const slot of h.slots) {
    const from = Math.max(start, slot.from ?? slot.at);
    const until = Math.min(h.now, slot.until ?? slot.at + h.bucket_s);
    if (!slot.coverage_s || until <= from) continue;
    const first = Math.floor((from - start) / step);
    for (let i = first; i < HOURS && groups[i].start < until; i++) {
      const entry = groups[i];
      const begin = Math.max(from, entry.start);
      const share = (Math.min(entry.end, until) - begin) / (until - from);
      if (entry.online === entry.covered) entry.at = begin;
      entry.covered += slot.coverage_s * share;
      entry.online += slot.online_s * share;
    }
  }
  for (const event of h.events) {
    if (event.kind !== "disconnected") continue;
    const i = Math.min(HOURS - 1, Math.floor((event.at - start) / step));
    if (groups[i]) groups[i].drop = event.at;
  }
  return groups;
}

function UptimeStrip({
  history,
  onFocus,
}: {
  history: DashboardHistory;
  onFocus: (selection: HistoryFocus) => void;
}) {
  const groups = useMemo(() => byHour(history), [history]);
  return (
    <div>
      <div className="flex gap-0.5">
        {groups.map((g) => {
          const level = !g.covered ? "gap" : !g.online ? "offline"
            : !g.drop && g.online === g.covered ? "online" : "partial";
          const range = t("dashboard.timeline.historyPeriod", {
            start: shortTime(g.start), end: shortTime(g.end),
          });
          const hint = [
            range,
            t(`dashboard.timeline.${level}`),
            g.covered ? pct(g.online / g.covered) : null,
            g.covered ? t("dashboard.timeline.sample", { time: formatDuration(g.covered) }) : null,
          ].filter(Boolean).join(" · ");
          return (
            <Tooltip key={g.start}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="group min-w-0 flex-1 py-2 outline-none enabled:cursor-pointer"
                  aria-label={hint}
                  disabled={!g.at && !g.drop}
                  onClick={() => onFocus(g.drop ? { at: g.drop, kind: "disconnected" } : { at: g.at })}
                >
                  <span
                    className={cn(
                      "block h-2.5 rounded-[3px] transition-transform group-enabled:group-hover:scale-y-150 group-focus-visible:ring-2 group-focus-visible:ring-ring",
                      tone[level],
                    )}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent>{hint}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {shortTime(groups[0].start)} – {shortTime(history.now)}
        </span>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {(["online", "partial", "offline", "gap"] as const).map((level) => (
            <span key={level} className="inline-flex items-center gap-1">
              <span className={cn("size-2 rounded-sm", tone[level])} />
              {t(`dashboard.timeline.${level}`)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Events({
  events,
  onFocus,
}: {
  events: HistoryEvent[];
  onFocus: (selection: HistoryFocus) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="border-t border-border/70 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <HistoryIcon className="size-4 text-muted-foreground" />
          {t("dashboard.timeline.events")}
        </h3>
        {events.length > PREVIEW && (
          <button
            type="button"
            className="cursor-pointer text-xs font-medium text-primary hover:underline"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t("dashboard.timeline.less") : t("dashboard.timeline.all", { count: events.length })}
          </button>
        )}
      </div>
      {events.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">{t("dashboard.timeline.empty")}</p>
      ) : (
        <ul className="mt-1 max-h-72 divide-y divide-border/60 overflow-y-auto">
          {(expanded ? events : events.slice(0, PREVIEW)).map((event, index) => (
            <li key={`${event.at}-${event.kind}-${index}`}>
              <button
                type="button"
                className="group flex w-full cursor-pointer items-center gap-2 py-2.5 text-start text-sm hover:text-primary"
                onClick={() => onFocus(event)}
              >
                <span className={cn("size-2 shrink-0 rounded-full", eventTone(event.kind))} />
                <span className="min-w-0 flex-1">{eventLabel(event.kind)}</span>
                <time className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {stamp(event.at)}
                </time>
                <span className="sr-only">{t("dashboard.timeline.view")}</span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NetworkHistory({
  history: h,
  error,
  retry,
  onFocus,
}: {
  history?: DashboardHistory;
  error: unknown;
  retry: () => void;
  onFocus: (selection: HistoryFocus) => void;
}) {
  const total = h && h.rx_bytes != null && h.tx_bytes != null ? h.rx_bytes + h.tx_bytes : null;
  const ready = h?.clock && (h.slots.length > 0 || h.events.length > 0);
  return (
    <section className="@container flex min-w-0 flex-col gap-4 rounded-2xl bg-card p-4 text-card-foreground sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("dashboard.timeline.title")}</h2>
        {ready && (
          <span className="text-xs text-muted-foreground">{t("dashboard.timeline.historyHint")}</span>
        )}
      </header>
      {error != null && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {historyRestricted(error)
            ? t("dashboard.timeline.restricted")
            : historyUnsupported(error)
              ? t("dashboard.timeline.unsupported")
              : t("dashboard.timeline.unavailable")}
          {h?.clock && t("dashboard.network.updated", { time: shortTime(h.now) })}
          <button type="button" onClick={retry} aria-label={t("common.action.refresh")} className="ms-auto cursor-pointer p-1">
            <RefreshCwIcon className="size-4" />
          </button>
        </div>
      )}
      {!ready && error == null && (
        <p className="text-sm text-muted-foreground">
          {h && !h.clock ? t("dashboard.timeline.clock") : t("dashboard.timeline.pending")}
        </p>
      )}
      {ready && h && (
        <>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-4 tabular-nums @xl:grid-cols-4 [&_dd]:mt-1 [&_dd]:text-lg [&_dd]:font-semibold [&_dt]:text-xs [&_dt]:text-muted-foreground [&_small]:text-xs [&_small]:text-muted-foreground">
            <div>
              <dt>{t("dashboard.timeline.connection")}</dt>
              <dd>{h.coverage_s > 0 ? pct(h.online_s / h.coverage_s) : "—"}</dd>
              <dd className="leading-4"><small>{t("dashboard.timeline.sample", { time: formatDuration(h.coverage_s) })}</small></dd>
            </div>
            <div>
              <dt>{t("dashboard.timeline.changes")}</dt>
              <dd>{h.coverage_s ? `${h.disconnects} / ${h.reconnects}` : "—"}</dd>
              <dd className="leading-4"><small>{t("dashboard.timeline.duration", { time: formatDuration(h.coverage_s ? h.online_s : null) })}</small></dd>
            </div>
            <div>
              <dt>{t("dashboard.timeline.signal")}</dt>
              <dd>{formatBytes(total)}</dd>
              <dd className="leading-4"><small>{t("dashboard.timeline.trafficWindow", { time: formatDuration(h.traffic_s) })}</small></dd>
            </div>
            <div>
              <dt className="flex items-center gap-1">
                {t("dashboard.timeline.share")}
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" aria-label={t("dashboard.timeline.shareHint")} className="-m-1 cursor-pointer p-1">
                      <InfoIcon className="size-3.5" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="gap-2 p-3 text-xs leading-relaxed tabular-nums">
                    <strong>{t("dashboard.timeline.engine", { size: formatBytes(h.proxy_bytes) })}</strong>
                    {h.paired_s > 0 && (
                      <p>{t("dashboard.timeline.comparison", {
                        proxy: formatBytes(h.paired_proxy_bytes),
                        total: formatBytes(h.paired_rx_tx_bytes),
                      })}</p>
                    )}
                    <p className="text-muted-foreground">{t("dashboard.timeline.shareHint")}</p>
                  </PopoverContent>
                </Popover>
              </dt>
              <dd>{h.proxy_share_pct != null ? `≈ ${h.proxy_share_pct.toFixed(1)}%` : "—"}</dd>
              <dd className="leading-4"><small>
                {h.paired_s ? t("dashboard.timeline.paired", { time: formatDuration(h.paired_s) }) : t("dashboard.timeline.noPair")}
              </small></dd>
            </div>
          </dl>
          <UptimeStrip history={h} onFocus={onFocus} />
          <Events events={h.events} onFocus={onFocus} />
        </>
      )}
    </section>
  );
}
