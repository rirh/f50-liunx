import { Link } from "react-router-dom";
import { AnimatedNumber } from "@/components/f50/animated-number";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePoll } from "@/hooks/use-live";
import { t } from "@/i18n";
import { formatBytes, formatDuration } from "@/lib/format";
import { useSeries } from "@/lib/series";
import { cn } from "@/lib/utils";
import { getCells, signalKeys } from "@/views/cellular/signal/api";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { BalanceTile } from "./balance-tile";
import { CarrierLogo } from "./carrier-logo";
import { SignalGrid } from "./device-meters";
import { SignalBars } from "./signal-bars";
import { CARRIER_NAME, carrierOf } from "../carrier";
import { DATA_PHASE_LABEL, RAT_LABEL, label } from "../labels";
import type { DashboardStatus, Part } from "../types";

const ok = <T,>(p?: Part<T>) => (p?.ok ? p.data : null);

function ServingCell() {
  const cells = useQuery({
    queryKey: signalKeys.cells,
    queryFn: getCells,
    refetchInterval: usePoll(5000, "cells"),
  });
  const detail = cells.data?.detail;
  const nr = detail?.nr;
  const lte = detail?.lte;
  if (cells.isError || detail?.error || (!nr && !lte)) return null;
  return (
    <Link
      to="/cellular/signal"
      className="flex items-start justify-between gap-2 text-xs hover:text-primary"
    >
      <span className="shrink-0 text-muted-foreground">{t("dashboard.network.serving")}</span>
      <span className="text-end font-medium tabular-nums">
        {nr && (
          <span className="block">
            {[nr.band > 0 ? `n${nr.band}` : "NR", nr.bw_mhz ? `${nr.bw_mhz} MHz` : null, `PCI ${nr.pci}`].filter(Boolean).join(" · ")}
          </span>
        )}
        {lte && (
          <span className="block">
            {[lte.band > 0 ? `B${lte.band}` : "LTE", lte.bw, `PCI ${lte.pci}`].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
    </Link>
  );
}

export function DeviceCard({ s }: { s: DashboardStatus }) {
  const modem = ok(s.modem);
  const data = ok(s.data);
  const signal = useSeries("signal");
  const carrier = carrierOf(modem?.operator);
  const name =
    (carrier && CARRIER_NAME[carrier]) ??
    modem?.operator ??
    (modem?.registered ? t("dashboard.hero.registered") : t("dashboard.hero.noNetwork"));
  const state = data?.state === "connected" && data.since_s != null
    ? t("dashboard.data.connectedFor", { time: formatDuration(data.since_s) })
    : data ? label(DATA_PHASE_LABEL, data.state) : t("common.state.readFailed");

  return (
    <article className="flex min-w-0 flex-col gap-3.5 rounded-2xl bg-card p-4 text-card-foreground">
      <header className="flex items-center gap-2.5">
        <CarrierLogo carrier={carrier} className="size-10" />
        <div className="min-w-0 flex-1">
          <Link to="/cellular/signal" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 hover:text-primary">
            <h2 className="max-w-full truncate text-base font-semibold">{name}</h2>
            {modem?.registered && modem.rat && (
              <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary">
                {label(RAT_LABEL, modem.rat)}
              </span>
            )}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full",
              data?.state === "connected" ? "bg-emerald-500" :
              !data || data.state === "failed" ? "bg-destructive" : "bg-amber-500",
            )} />
            <Link to="/cellular/data" className="hover:text-primary">{state}</Link>
            {data && <Link to="/cellular/sim" className="hover:text-primary">· SIM {data.slot}</Link>}
          </div>
        </div>
        {modem && <SignalBars bars={modem.bars} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="-mx-1.5 text-muted-foreground" aria-label={t("dashboard.device.more")}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild><Link to="/cellular/signal">{t("dashboard.hero.mobile")}</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link to="/cellular/data">{t("dashboard.data.title")}</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link to="/cellular/traffic">{t("dashboard.hero.usage")}</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link to="/system/overview">{t("dashboard.hero.system")}</Link></DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {modem?.registered && <ServingCell />}
      {data?.addresses[0] && (
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground">{t("dashboard.network.address")}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Link to="/cellular/data" className="truncate font-medium tabular-nums hover:text-primary">
                {data.addresses[0]}{data.addresses.length > 1 && ` +${data.addresses.length - 1}`}
              </Link>
            </TooltipTrigger>
            <TooltipContent className="flex flex-col gap-1">
              {data.addresses.map((address) => <span key={address}>{address}</span>)}
            </TooltipContent>
          </Tooltip>
        </div>
      )}
      <div className="border-t border-border/70 pt-3">
        <SignalGrid points={modem?.registered ? signal : []} />
      </div>
    </article>
  );
}

export function PlanCard({ s }: { s: DashboardStatus }) {
  const traffic = ok(s.traffic);
  const balance = ok(s.balance);
  const cycle = traffic?.clock ? traffic.cycle : null;
  const cap = traffic?.cap;
  const remaining = cycle && cap && cap.bytes > 0 ? cap.bytes - cycle.used : null;
  const percent = cycle && cap && cap.bytes > 0 ? (cycle.used / cap.bytes) * 100 : null;

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground">
      <Link to="/cellular/traffic" className="group flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="text-sm font-semibold group-hover:text-primary">{t("dashboard.network.cycle")}</h2>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            {cycle && t("dashboard.hero.daysLeft", { n: cycle.days_left })}
            <ChevronRightIcon className="size-3.5" />
          </span>
        </div>
        {cycle && cap ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
              <AnimatedNumber value={cycle.used} format={formatBytes} className="text-xl font-semibold" />
              <span className="text-xs text-muted-foreground">
                / {cap.bytes > 0 ? formatBytes(cap.bytes) : t("dashboard.device.unlimited")}
              </span>
              {percent != null && (
                <span className={cn("ms-auto text-sm font-medium", percent > 100 ? "text-destructive" : "text-primary")}>
                  {percent.toFixed(1)}%
                </span>
              )}
            </div>
            {percent != null && (
              <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full motion-safe:transition-[width]",
                    cap.level === "over" ? "bg-destructive" : cap.level === "warn" ? "bg-amber-500" : "bg-primary",
                  )}
                  style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                />
              </div>
            )}
            <div className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground tabular-nums">
              <span>{cycle.start.slice(5)} – {cycle.last.slice(5)}</span>
              {remaining != null && (
                <span>{t(remaining < 0 ? "dashboard.network.over" : "dashboard.network.left", { size: formatBytes(Math.abs(remaining)) })}</span>
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            {traffic && !traffic.clock ? t("dashboard.timeline.clock") : t("dashboard.network.trafficUnavailable")}
          </p>
        )}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("dashboard.network.today")}</span>
          <AnimatedNumber
            value={traffic?.clock ? traffic.today.rx + traffic.today.tx : null}
            format={formatBytes}
            className="text-base font-semibold"
          />
        </div>
        {balance && <BalanceTile b={balance} />}
      </div>
    </section>
  );
}
