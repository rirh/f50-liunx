import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatedNumber } from "@/components/f50/animated-number";
import { SweepShine } from "@/components/ui/sweep-shine";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePoll } from "@/hooks/use-live";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { formatBytes, formatDuration, formatTime } from "@/lib/format";
import { useSeries } from "@/lib/series";
import { cn, tempTone } from "@/lib/utils";
import { getCells, signalKeys } from "@/views/cellular/signal/api";
import { ROUTING_ICON } from "@/views/proxy/lib/configs";
import { allNodes, latencyTone, rateText } from "@/views/proxy/lib/format";
import { useRates } from "@/views/proxy/lib/rates";
import { useProfile, useSetProxy } from "@/views/proxy/queries";
import type { ProxyStatus } from "@/views/proxy/types";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  MessageSquareIcon,
  RadioTowerIcon,
  UsbIcon,
  WifiIcon,
} from "lucide-react";
import { toast } from "@/components/ui/toast";
import { CarrierLogo } from "./carrier-logo";
import { SignalGrid } from "./device-meters";
import { F50HardwareVisual } from "./f50-hardware-visual";
import { SignalBars } from "./signal-bars";
import { DataSwitch, WifiSwitch } from "./switches";
import { CARRIER_NAME, carrierOf } from "../carrier";
import { proxyIssue } from "../health";
import { type DashboardHistory, type HistoryFocus } from "../history";
import { DATA_PHASE_LABEL, RAT_LABEL, USB_ROLE_LABEL, label } from "../labels";
import type { DashboardStatus, Part } from "../types";

const ok = <T,>(p?: Part<T>) => (p?.ok ? p.data : null);

const HOURS = 24;
const uptimeTone = {
  online: "bg-emerald-500",
  partial: "bg-amber-400",
  offline: "bg-destructive",
  gap: "bg-muted-foreground/15",
};

const shortTime = (sec: number) => formatTime(sec).slice(11, 16);
const pctLabel = (ratio: number) =>
  ratio >= 1
    ? "100%"
    : ratio > 0.9999
      ? ">99.99%"
      : `${(ratio * 100).toFixed(1)}%`;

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

function KvRow({
  name,
  value,
  to,
  copyValue,
  tooltip,
  valueClassName,
}: {
  name: string;
  value: React.ReactNode;
  to?: string;
  copyValue?: string;
  tooltip?: React.ReactNode;
  valueClassName?: string;
}) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    if (!copyValue) return;
    void copyText(copyValue).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => toast.error(t("dashboard.device.copyFailed")),
    );
  };

  const content = to ? (
    <Link to={to} className="truncate hover:text-primary">
      {value}
    </Link>
  ) : (
    <span className="truncate">{value}</span>
  );

  return (
    <div className="flex min-w-0 items-center justify-between gap-2 py-1 text-xs leading-5">
      <span className="shrink-0 text-muted-foreground">{name}</span>
      <div
        className={cn(
          "flex min-w-0 items-center gap-1 font-medium tabular-nums",
          valueClassName,
        )}
      >
        {tooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>{content}</TooltipTrigger>
            <TooltipContent className="flex flex-col gap-0.5 text-2xs tabular-nums">
              {tooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          content
        )}
        {copyValue && (
          <button
            type="button"
            onClick={handleCopy}
            className="shrink-0 rounded p-0.5 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
            title={copied ? t("common.action.copied") : t("common.action.copy")}
            aria-label={t("common.action.copy")}
          >
            {copied ? (
              <CheckIcon className="size-3 text-emerald-500" />
            ) : (
              <CopyIcon className="size-3" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

function CompactUptimeBar({
  history,
  onFocus,
}: {
  history: DashboardHistory;
  onFocus: (selection: HistoryFocus) => void;
}) {
  const groups = useMemo(() => byHour(history), [history]);
  const ratio =
    history.coverage_s > 0 ? history.online_s / history.coverage_s : null;
  const drops = history.events.filter((e) => e.kind === "disconnected").length;

  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-2xs tabular-nums">
        <span className="font-medium text-emerald-700 dark:text-emerald-400">
          {t("dashboard.console.health24h")}{" "}
          {ratio != null ? pctLabel(ratio) : "—"}
        </span>
        <span className="text-muted-foreground">
          {t("dashboard.console.drops", { count: drops })}
        </span>
      </div>
      <div className="flex h-2 gap-[2px]" role="list">
        {groups.map((g) => {
          const level = !g.covered
            ? "gap"
            : !g.online
              ? "offline"
              : !g.drop && g.online === g.covered
                ? "online"
                : "partial";
          const range = t("dashboard.timeline.historyPeriod", {
            start: shortTime(g.start),
            end: shortTime(g.end),
          });
          const labelText = `${range} · ${t(`dashboard.timeline.${level}`)}`;
          return (
            <Tooltip key={g.start}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  disabled={!g.covered}
                  aria-label={labelText}
                  onClick={() =>
                    g.covered &&
                    onFocus(
                      g.drop
                        ? { at: g.drop, kind: "disconnected" }
                        : { at: g.at || g.start },
                    )
                  }
                  className={cn(
                    "h-full flex-1 rounded-[2px] transition-opacity hover:opacity-75 disabled:pointer-events-none",
                    uptimeTone[level],
                  )}
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="text-2xs tabular-nums">
                {labelText}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}

export function DeviceRail({
  s,
  proxy,
  history,
  onlineCount,
  onFocusHistory,
}: {
  s: DashboardStatus;
  proxy?: ProxyStatus;
  history?: DashboardHistory;
  onlineCount: number;
  onFocusHistory: (selection: HistoryFocus) => void;
}) {
  const modem = ok(s.modem);
  const data = ok(s.data);
  const wifi = ok(s.wifi);
  const usb = ok(s.usb);
  const system = ok(s.system);
  const traffic = ok(s.traffic);
  const balance = ok(s.balance);
  const sms = ok(s.sms);

  const sysSeries = useSeries("system");
  const signalSeries = useSeries("signal");
  const cells = useQuery({
    queryKey: signalKeys.cells,
    queryFn: getCells,
    refetchInterval: usePoll(5000, "cells"),
  });

  const { data: profile } = useProfile();
  const setProxy = useSetProxy();
  const proxyRates = useRates();
  const latestProxyRate = proxyRates.at(-1);

  const carrier = carrierOf(modem?.operator);
  const carrierName =
    (carrier && CARRIER_NAME[carrier]) ??
    modem?.operator ??
    (modem?.registered
      ? t("dashboard.hero.registered")
      : t("dashboard.hero.noNetwork"));

  const nr = cells.data?.detail?.nr;
  const lte = cells.data?.detail?.lte;
  const servingCell = nr
    ? [
        nr.band > 0 ? `n${nr.band}` : "NR",
        nr.bw_mhz ? `${nr.bw_mhz} MHz` : null,
        `PCI ${nr.pci}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : lte
      ? [lte.band > 0 ? `B${lte.band}` : "LTE", lte.bw, `PCI ${lte.pci}`]
          .filter(Boolean)
          .join(" · ")
      : null;

  const cpuPct = sysSeries.at(-1)?.cpu ?? null;
  const memTotal = system?.memory.total_kb ?? null;
  const memAvail = system?.memory.avail_kb ?? null;
  const memUsed =
    memTotal != null && memAvail != null ? Math.max(0, memTotal - memAvail) : null;
  const hottest = system?.temperatures.hottest ?? null;

  const cycle = traffic?.clock ? traffic.cycle : null;
  const cap = traffic?.cap;
  const planPct =
    cycle && cap && cap.bytes > 0
      ? Math.min(100, (cycle.used / cap.bytes) * 100)
      : null;

  const selectedNode = profile
    ? allNodes(profile).find((n) => n.id === profile.selected)
    : undefined;
  const proxyEnabled = proxy?.enabled ?? profile?.enabled ?? false;
  const proxyRouting = proxy?.routing ?? profile?.routing ?? "rule";
  const proxyRunning = proxy?.state === "running";
  const RoutingIcon = ROUTING_ICON[proxyRouting];
  const pIssue = proxyIssue(proxy);
  const proxyDelay =
    proxyRunning && proxyRouting !== "direct" && !pIssue
      ? proxy?.health?.delay_ms
      : null;

  const primaryAddr = data?.addresses[0];

  return (
    <aside className="flex min-w-0 flex-col rounded-2xl bg-card text-card-foreground">
      {/* 1. Hardware Hero & Core Specs */}
      <div className="flex flex-col items-center px-4 pt-5 pb-4">
        <F50HardwareVisual
          cellularState={
            data?.state === "connected"
              ? "connected"
              : data?.state === "connecting"
                ? "connecting"
                : "down"
          }
          wifiOn={!!wifi?.enabled}
          hot={!!system?.heat_alarm}
        />

        <div className="mt-2.5 text-2xs text-muted-foreground tabular-nums">
          {system?.uptime != null
            ? t("dashboard.overview.uptime", { time: formatDuration(system.uptime) })
            : data
              ? label(DATA_PHASE_LABEL, data.state)
              : "—"}
        </div>

        {/* Single crisp 3-item status pill */}
        <div className="mt-2.5 grid w-full grid-cols-3 divide-x divide-border/70 rounded-xl bg-muted/65 py-1.5 text-center text-2xs font-medium tabular-nums">
          <Link to="/cellular/signal" className="truncate px-1.5 hover:text-primary">
            {modem?.registered && modem.rat ? label(RAT_LABEL, modem.rat) : "—"}
            {data ? ` · SIM ${data.slot}` : ""}
          </Link>
          <Link to="/network/wifi" className="truncate px-1.5 hover:text-primary">
            {wifi?.enabled && !wifi.client_mode ? `${wifi.band} GHz` : "Wi-Fi"}
          </Link>
          <Link to="/system/overview" className="truncate px-1.5 hover:text-primary">
            {t("dashboard.console.clientsCount", { count: onlineCount })}
          </Link>
        </div>

        {/* Essential 5-row KV summary */}
        <div className="mt-3.5 w-full">
          {primaryAddr && (
            <KvRow
              name={t("dashboard.network.address")}
              value={
                <>
                  {primaryAddr}
                  {data.addresses.length > 1 && (
                    <span className="ms-1 text-2xs text-muted-foreground">
                      +{data.addresses.length - 1}
                    </span>
                  )}
                </>
              }
              copyValue={primaryAddr}
              to="/cellular/data"
              tooltip={
                data.addresses.length > 1
                  ? data.addresses.map((addr) => <span key={addr}>{addr}</span>)
                  : undefined
              }
            />
          )}
          {servingCell && (
            <KvRow
              name={t("dashboard.network.serving")}
              value={servingCell}
              to="/cellular/signal"
            />
          )}
          <KvRow
            name={t("dashboard.console.cpuMem")}
            to="/system/overview"
            value={
              <>
                {cpuPct != null ? `${cpuPct.toFixed(1)}%` : "—"}
                {memUsed != null && memTotal != null && (
                  <span className="text-muted-foreground">
                    {" · "}
                    {formatBytes(memUsed * 1024)} / {formatBytes(memTotal * 1024)}
                  </span>
                )}
              </>
            }
          />
          <KvRow
            name={t("dashboard.console.temperature")}
            to="/system/thermal"
            valueClassName={cn(hottest != null && tempTone(hottest))}
            value={hottest != null ? `${hottest.toFixed(1)} °C` : "—"}
          />
          {system?.conns != null && (
            <KvRow
              name={t("dashboard.console.conns")}
              to="/system/overview"
              value={system.conns.toLocaleString()}
            />
          )}
        </div>
      </div>

      {/* 2. Carrier, 5G RF Signal, Plan & 24h Link Health */}
      <div className="border-t border-border/60 px-4 py-4">
        <div className="flex items-center justify-between gap-2">
          <Link
            to="/cellular/signal"
            className="flex min-w-0 items-center gap-2 hover:text-primary"
          >
            <CarrierLogo carrier={carrier} className="size-6 shrink-0" />
            <span className="truncate text-sm font-semibold">{carrierName}</span>
          </Link>
          {modem && <SignalBars bars={modem.bars} />}
        </div>

        <div className="mt-3">
          <SignalGrid points={modem?.registered ? signalSeries : []} />
        </div>

        <div className="mt-3.5 space-y-1.5">
          {cycle && cap && (
            <>
              <Link
                to="/cellular/traffic"
                className="flex items-baseline justify-between gap-2 text-xs tabular-nums hover:text-primary"
              >
                <span className="text-muted-foreground">
                  {t("dashboard.network.cycle")}
                </span>
                <span className="font-medium">
                  <AnimatedNumber value={cycle.used} format={formatBytes} />
                  {cap.bytes > 0 && (
                    <span className="text-muted-foreground">
                      {" / "}
                      {formatBytes(cap.bytes)}
                    </span>
                  )}
                  {planPct != null && (
                    <span className="ms-1 text-2xs text-primary">
                      {planPct.toFixed(1)}%
                    </span>
                  )}
                </span>
              </Link>
              {planPct != null && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      cap.level === "over"
                        ? "bg-destructive"
                        : cap.level === "warn"
                          ? "bg-amber-500"
                          : "bg-primary",
                    )}
                    style={{ width: `${planPct}%` }}
                  />
                </div>
              )}
            </>
          )}
          <div className="flex items-center justify-between gap-2 pt-0.5 text-xs tabular-nums">
            <span className="text-muted-foreground">
              {t("dashboard.network.today")}
            </span>
            <span className="font-medium">
              {traffic?.clock
                ? formatBytes(traffic.today.rx + traffic.today.tx)
                : "—"}
            </span>
          </div>
          {balance && balance.amount != null && (
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">
                {t("dashboard.balance.title")}
              </span>
              <Link
                to="/cellular/sim"
                className={cn(
                  "font-semibold hover:underline",
                  balance.amount < 15
                    ? "text-destructive"
                    : "text-foreground",
                )}
              >
                ¥{balance.amount.toFixed(2)}
              </Link>
            </div>
          )}
        </div>

        {history?.clock && history.bucket_s > 0 && history.window_s > 0 && (
          <CompactUptimeBar history={history} onFocus={onFocusHistory} />
        )}
      </div>

      {/* 3. Proxy & Routing */}
      {(proxy || profile) && (
        <div className="border-t border-border/60 px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <Link
              to="/proxy"
              className="flex min-w-0 items-center gap-1.5 text-xs font-semibold hover:text-primary"
            >
              <span>{t("dashboard.network.proxy")}</span>
            </Link>
            <Switch
              aria-label={
                proxyEnabled ? t("proxy.hero.turnOff") : t("proxy.hero.turnOn")
              }
              checked={setProxy.isPending ? !proxyEnabled : proxyEnabled}
              disabled={
                !proxy || setProxy.isPending || (!proxyEnabled && !selectedNode)
              }
              onCheckedChange={(on) => setProxy.mutate({ enabled: on })}
            />
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
            <Link
              to="/proxy/node"
              className="flex min-w-0 items-center gap-1.5 font-medium hover:text-primary"
            >
              <RoutingIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {proxy?.node?.name || selectedNode?.name || t("proxy.hero.noNode")}
              </span>
            </Link>
            {proxyDelay != null && proxyDelay > 0 && (
              <span
                className={cn(
                  "shrink-0 text-2xs font-medium tabular-nums",
                  latencyTone(proxyDelay),
                )}
              >
                {proxyDelay} ms
              </span>
            )}
          </div>

          {setProxy.isPending ? (
            <div className="mt-1.5 text-2xs text-muted-foreground">
              <SweepShine>
                {proxyEnabled
                  ? t("proxy.hero.stopping")
                  : t("proxy.hero.starting")}
              </SweepShine>
            </div>
          ) : pIssue ? (
            <div
              className={cn(
                "mt-1.5 text-2xs",
                pIssue.bad
                  ? "text-destructive"
                  : "text-amber-600 dark:text-amber-400",
              )}
            >
              {pIssue.text}
            </div>
          ) : (
            proxyRunning &&
            proxy && (
              <Link
                to="/proxy/data"
                className="mt-2 flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums hover:text-primary"
              >
                <span>
                  <span className="text-[#16A34A] dark:text-[#4ADE80]">
                    ↓ {latestProxyRate ? rateText(latestProxyRate.down) : "—"}
                  </span>
                  {" · "}
                  <span className="text-[#2563EB] dark:text-[#60A5FA]">
                    ↑ {latestProxyRate ? rateText(latestProxyRate.up) : "—"}
                  </span>
                </span>
                <span>{formatBytes(proxy.up + proxy.down)}</span>
              </Link>
            )
          )}
        </div>
      )}

      {/* 4. Quick Controls */}
      <div className="border-t border-border/60 px-4 py-4">
        <div className="space-y-2.5">
          {data && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <Link
                to="/cellular/data"
                className="flex min-w-0 items-center gap-2 hover:text-primary"
              >
                <RadioTowerIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="truncate font-medium">
                  {t("dashboard.quick.data")}
                </span>
              </Link>
              <DataSwitch data={data} />
            </div>
          )}
          {wifi && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <Link
                to="/network/wifi"
                className="flex min-w-0 items-center gap-2 hover:text-primary"
              >
                <WifiIcon className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                <span className="truncate font-medium">
                  {t("dashboard.quick.wifi")}
                </span>
              </Link>
              <WifiSwitch wifi={wifi} />
            </div>
          )}
          <Link
            to="/network/usb"
            className="flex items-center justify-between gap-2 text-xs hover:text-primary"
          >
            <span className="flex min-w-0 items-center gap-2">
              <UsbIcon className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
              <span className="truncate font-medium">
                {t("dashboard.console.usbLink")}
              </span>
            </span>
            <span className="flex items-center gap-1 text-2xs text-muted-foreground tabular-nums">
              {system?.usb_link?.speed ??
                (usb ? label(USB_ROLE_LABEL, usb.role) : "—")}
              <ChevronRightIcon className="size-3" />
            </span>
          </Link>
          {sms && sms.unread > 0 && (
            <Link
              to="/sms"
              className="flex items-center justify-between gap-2 text-xs hover:text-primary"
            >
              <span className="flex min-w-0 items-center gap-2">
                <MessageSquareIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span className="truncate font-medium">
                  {t("dashboard.sms.unread")}
                </span>
              </span>
              <span className="flex items-center gap-1 text-2xs font-semibold text-destructive tabular-nums">
                {sms.unread}
                <ChevronRightIcon className="size-3" />
              </span>
            </Link>
          )}
        </div>
      </div>
    </aside>
  );
}
