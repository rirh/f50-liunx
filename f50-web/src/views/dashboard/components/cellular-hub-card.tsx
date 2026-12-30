import { useState } from "react";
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
import { copyText } from "@/lib/clipboard";
import { formatBytes, formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { getCells, getIdentity, signalKeys } from "@/views/cellular/signal/api";
import { getCardSummary, simKeys } from "@/views/cellular/sim/api";
import { daysUntil } from "@/views/cellular/sim/presets";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
} from "lucide-react";
import { BalanceTile } from "./balance-tile";
import { CarrierLogo } from "./carrier-logo";
import { CopyTag, maskNumber } from "./copy-tag";
import { SignalBars } from "./signal-bars";
import { ThroughputChart } from "./throughput-chart";
import { CARRIER_NAME, carrierOf } from "../carrier";
import type { DashboardHistory, HistoryFocus } from "../history";
import { DATA_PHASE_LABEL, RAT_LABEL, label } from "../labels";
import type { DashboardStatus, Part } from "../types";

const ok = <T,>(p?: Part<T>) => (p?.ok ? p.data : null);

/** Clean borderless inline IP address readout with click-to-copy and full tooltip. */
function AddressItem({
  tag,
  value,
  to,
}: {
  tag: string;
  value: string;
  to: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    copyText(value).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => toast.error(t("dashboard.device.copyFailed")),
    );

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs tabular-nums">
      <span className="shrink-0 text-2xs font-medium text-muted-foreground">
        {tag}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to={to}
            className="min-w-0 truncate font-medium text-foreground/90 hover:text-primary"
          >
            {value}
          </Link>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs break-all text-2xs tabular-nums">
          {value}
        </TooltipContent>
      </Tooltip>
      <button
        type="button"
        onClick={() => void copy()}
        title={copied ? t("common.action.copied") : t("common.action.copy")}
        aria-label={`${tag} ${t("common.action.copy")}`}
        className="shrink-0 rounded p-0.5 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
      >
        {copied ? (
          <CheckIcon className="size-3 text-emerald-500" />
        ) : (
          <CopyIcon className="size-3" />
        )}
      </button>
    </div>
  );
}

function MetaTag({
  to,
  tip,
  children,
  className,
}: {
  to: string;
  tip: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={to}
          className={cn(
            "inline-flex h-5 items-center gap-1 rounded-[5px] bg-foreground/[0.05] px-1.5 text-2xs leading-none font-medium text-muted-foreground tabular-nums transition-colors hover:bg-foreground/[0.1] hover:text-foreground",
            className,
          )}
        >
          {children}
        </Link>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-60 text-2xs">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Clean two-part Cellular Hub Card:
 * Part 1 — Base Info: carrier identity, phone number, cell & IPv4/IPv6, and compact Plan + Balance strip.
 * Part 2 — Unified Live Chart: One UI capsule throughput bars + switchable RSRP/SINR/RSRQ/Delay trend line.
 */
export function CellularHubCard({
  s,
  history,
  focus,
  onClearFocus,
}: {
  s: DashboardStatus;
  history?: DashboardHistory;
  focus?: HistoryFocus;
  onClearFocus?: () => void;
}) {
  const modem = ok(s.modem);
  const data = ok(s.data);
  const traffic = ok(s.traffic);
  const balance = ok(s.balance);

  const cells = useQuery({
    queryKey: signalKeys.cells,
    queryFn: getCells,
    refetchInterval: usePoll(5000, "cells"),
  });
  const identity = useQuery({
    queryKey: ["modem", "identity"],
    queryFn: ({ signal }) => getIdentity(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const cardSummary = useQuery({
    queryKey: simKeys.cardSummary,
    queryFn: getCardSummary,
    staleTime: 60_000,
  });

  const phoneNumber = identity.data?.msisdn;
  const card = cardSummary.data;
  const planTitle =
    card?.alias ||
    traffic?.plan ||
    card?.plan_name ||
    t("dashboard.network.cycle");
  const cardExpDays = card?.expires_at ? daysUntil(card.expires_at) : null;

  const detail = cells.data?.detail;
  const nr = detail?.nr;
  const lte = detail?.lte;
  const cellBand = nr
    ? nr.band > 0
      ? `n${nr.band}`
      : "NR"
    : lte
      ? lte.band > 0
        ? `B${lte.band}`
        : "LTE"
      : null;
  const cellBw = nr
    ? nr.bw_mhz
      ? `${nr.bw_mhz} MHz`
      : null
    : lte?.bw || null;
  const cellPci = nr ? `PCI ${nr.pci}` : lte ? `PCI ${lte.pci}` : null;
  const cellRat = nr ? "5G NR" : "4G LTE";

  const carrier = carrierOf(modem?.operator);
  const name =
    (carrier && CARRIER_NAME[carrier]) ??
    modem?.operator ??
    (modem?.registered
      ? t("dashboard.hero.registered")
      : t("dashboard.hero.noNetwork"));
  const state =
    data?.state === "connected" && data.since_s != null
      ? t("dashboard.data.connectedFor", { time: formatDuration(data.since_s) })
      : data
        ? label(DATA_PHASE_LABEL, data.state)
        : t("common.state.readFailed");

  const ipv4 = data?.addresses.find((a) => !a.includes(":")) ?? null;
  const ipv6 = data?.addresses.find((a) => a.includes(":")) ?? null;

  const cycle = traffic?.clock ? traffic.cycle : null;
  const cap = traffic?.cap;
  const remaining =
    cycle && cap && cap.bytes > 0 ? cap.bytes - cycle.used : null;
  const percent =
    cycle && cap && cap.bytes > 0 ? (cycle.used / cap.bytes) * 100 : null;

  return (
    <article className="@container flex min-w-0 flex-col rounded-2xl bg-card p-4 text-card-foreground">
      {/* ================= PART 1: 基础信息 ================= */}
      <div className="flex flex-col gap-2.5">
        {/* Header: Carrier + RAT + Phone + Cell + Signal */}
        <header className="flex items-start gap-2.5">
          <CarrierLogo carrier={carrier} className="mt-0.5 size-9 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Link
                to="/cellular/signal"
                className="flex min-w-0 items-center gap-1.5 hover:text-primary"
              >
                <h2 className="truncate text-base font-semibold">{name}</h2>
                {modem?.registered && modem.rat && (
                  <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary">
                    {label(RAT_LABEL, modem.rat)}
                  </span>
                )}
              </Link>
              {phoneNumber && (
                <CopyTag
                  label={t("dashboard.device.number")}
                  value={phoneNumber}
                  shown={maskNumber(phoneNumber)}
                />
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <MetaTag
                to="/cellular/data"
                tip={t("dashboard.console.tagDataTip")}
                className={
                  data?.state === "connected"
                    ? "bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-300"
                    : !data || data.state === "failed"
                      ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
                      : "bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400"
                }
              >
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    data?.state === "connected"
                      ? "bg-emerald-500"
                      : !data || data.state === "failed"
                        ? "bg-destructive"
                        : "bg-amber-500",
                  )}
                />
                {state}
              </MetaTag>
              {data && (
                <MetaTag
                  to="/cellular/sim"
                  tip={t("dashboard.console.tagSimTip")}
                >
                  SIM {data.slot}
                </MetaTag>
              )}
              {modem?.registered && cellBand && (
                <MetaTag
                  to="/cellular/signal"
                  tip={t("dashboard.console.tagBandTip", { rat: cellRat })}
                >
                  {cellBand}
                </MetaTag>
              )}
              {modem?.registered && cellBw && (
                <MetaTag
                  to="/cellular/signal"
                  tip={t("dashboard.console.tagBwTip")}
                >
                  {cellBw}
                </MetaTag>
              )}
              {modem?.registered && cellPci && (
                <MetaTag
                  to="/cellular/signal"
                  tip={t("dashboard.console.tagPciTip")}
                >
                  {cellPci}
                </MetaTag>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {modem && <SignalBars bars={modem.bars} />}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-me-1.5 text-muted-foreground"
                  aria-label={t("dashboard.device.more")}
                >
                  <EllipsisIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <Link to="/cellular/signal">{t("dashboard.hero.mobile")}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/cellular/data">{t("dashboard.data.title")}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/cellular/traffic">{t("dashboard.hero.usage")}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/system/overview">{t("dashboard.hero.system")}</Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {/* Clean borderless IPv4 & IPv6 line */}
        {(ipv4 || ipv6) && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border/50 pt-2">
            {ipv4 && <AddressItem tag="IPv4" value={ipv4} to="/cellular/data" />}
            {ipv6 && <AddressItem tag="IPv6" value={ipv6} to="/cellular/data" />}
          </div>
        )}

        {/* Compact Plan + Traffic + Balance bar */}
        {(cycle || balance || card) && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 px-3 py-2.5">
            <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs tabular-nums">
                <Link
                  to="/cellular/sim"
                  className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 hover:text-primary"
                >
                  <span className="truncate font-semibold text-foreground">
                    {planTitle}
                  </span>
                  {(card?.plan_price ||
                    (card?.expires_at && cardExpDays != null)) && (
                    <span
                      className={cn(
                        "text-2xs",
                        cardExpDays != null && cardExpDays < 0
                          ? "text-destructive"
                          : cardExpDays != null &&
                              cardExpDays <= (card?.remind_days || 15)
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-muted-foreground",
                      )}
                      title={card?.expires_at}
                    >
                      {[
                        card?.plan_price,
                        cardExpDays != null && cardExpDays >= 0
                          ? t("dashboard.hero.daysLeft", { n: cardExpDays })
                          : card?.expires_at,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </Link>

                {cycle && cap && (
                  <Link
                    to="/cellular/traffic"
                    className="inline-flex shrink-0 items-baseline gap-1 hover:text-primary"
                  >
                    <strong className="font-semibold text-foreground">
                      <AnimatedNumber value={cycle.used} format={formatBytes} />
                    </strong>
                    {cap.bytes > 0 && (
                      <span className="text-muted-foreground">
                        / {formatBytes(cap.bytes)}
                      </span>
                    )}
                    {percent != null && (
                      <span
                        className={cn(
                          "font-semibold",
                          cap.level === "over"
                            ? "text-destructive"
                            : cap.level === "warn"
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-primary",
                        )}
                      >
                        {percent.toFixed(1)}%
                      </span>
                    )}
                  </Link>
                )}
              </div>

              {percent != null && (
                <Link
                  to="/cellular/traffic"
                  className="block h-1.5 w-full overflow-hidden rounded-full bg-background/80 dark:bg-background/40"
                >
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      cap?.level === "over"
                        ? "bg-destructive"
                        : cap?.level === "warn"
                          ? "bg-amber-500"
                          : "bg-primary",
                    )}
                    style={{ width: `${Math.min(100, percent)}%` }}
                  />
                </Link>
              )}

              {cycle && (
                <div className="flex flex-wrap items-center justify-between gap-x-3 text-2xs text-muted-foreground tabular-nums">
                  <span>
                    {t("dashboard.network.today")}{" "}
                    <strong className="font-medium text-foreground">
                      {formatBytes(traffic!.today.rx + traffic!.today.tx)}
                    </strong>
                    {" · "}
                    {cycle.start.slice(5)}–{cycle.last.slice(5)}
                  </span>
                  <Link
                    to="/cellular/traffic"
                    className="inline-flex items-center gap-0.5 hover:text-primary"
                  >
                    {remaining != null && (
                      <span>
                        {remaining >= 0
                          ? t("dashboard.network.left", {
                              size: formatBytes(remaining),
                            })
                          : t("dashboard.network.over", {
                              size: formatBytes(-remaining),
                            })}
                        {" · "}
                      </span>
                    )}
                    {t("dashboard.hero.daysLeft", { n: cycle.days_left })}
                    <ChevronRightIcon className="size-3" />
                  </Link>
                </div>
              )}
            </div>

            {balance && (
              <div className="shrink-0">
                <BalanceTile b={balance} />
              </div>
            )}
          </div>
        )}
      </div>

      {/* ================= PART 2: 动态信息（吞吐 + 信号/延迟合一图） ================= */}
      <div className="mt-3.5 border-t border-border/60 pt-3.5">
        <ThroughputChart
          embedded
          s={s}
          history={history}
          focus={focus}
          onClearFocus={onClearFocus}
        />
      </div>
    </article>
  );
}
