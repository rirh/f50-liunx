import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { usePoll } from "@/hooks/use-live";
import { prefersReducedMotion, useStaggerIn } from "@/hooks/use-motion";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getCardSummary, simKeys } from "@/views/cellular/sim/api";
import { daysUntil } from "@/views/cellular/sim/presets";
import { useProxyStatus } from "@/views/proxy/queries";
import { getClients, systemKeys } from "@/views/system/overview/api";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarClockIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { STATUS_KEY, getStatus } from "./api";
import { CellularHubCard } from "./components/cellular-hub-card";
import { ClientOverview } from "./components/client-overview";
import { onlineClients, wifiQuality } from "./components/client-stats";
import { NetworkHistory } from "./components/network-history";
import { ProxyCard } from "./components/proxy-card";
import { ServiceList } from "./components/service-list";
import { Shortcuts } from "./components/shortcuts";
import { SystemCard } from "./components/system-card";
import { issuesOf } from "./health";
import {
  type HistoryFocus,
  historyRestricted,
  useDashboardHistory,
} from "./history";
import type { DashboardStatus } from "./types";

function Health({
  s,
  proxy,
  stale,
}: {
  s: DashboardStatus;
  proxy: ReturnType<typeof useProxyStatus>;
  stale: boolean;
}) {
  const clients = useQuery({
    queryKey: systemKeys.clients,
    queryFn: getClients,
    enabled: false,
  });
  const issues = issuesOf(s, proxy.isError ? undefined : proxy.data);
  if (proxy.isError)
    issues.push({
      bad: false,
      to: "/proxy",
      text: t("dashboard.network.proxyUnavailable"),
    });
  const wifi = s.wifi?.ok ? s.wifi.data : undefined;
  if (wifi?.enabled && !wifi.client_mode && clients.isSuccess) {
    const count = onlineClients(clients.data, wifi).filter(
      (c) => c.connection === "wifi" && wifiQuality(c.signal) === "weak",
    ).length;
    if (count)
      issues.push({
        bad: false,
        to: "/system/overview",
        text: t("dashboard.network.weakWifi", { count }),
      });
  }
  if (!issues.length) {
    if (stale || proxy.isPending) return null;
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2Icon aria-hidden className="size-3" />
        {t("dashboard.health.ok")}
      </span>
    );
  }
  const first = issues[0];
  const chip = cn(
    "inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-start text-2xs font-medium",
    first.bad
      ? "bg-destructive/10 text-destructive"
      : "bg-amber-500/10 text-amber-800 dark:text-amber-400",
  );
  const badge = (
    <>
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />
      {first.text}
    </>
  );
  if (issues.length === 1)
    return (
      <Link className={chip} to={first.to}>
        {badge}
      </Link>
    );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={chip}
          aria-label={t("dashboard.health.attention", { count: issues.length })}
        >
          {badge} <span className="ms-1">+{issues.length - 1}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-h-[65svh] gap-0 overflow-y-auto p-1.5">
        {issues.map(({ text, bad, to }) => (
          <Link
            key={text}
            to={to}
            className="flex items-center gap-2 rounded-lg p-2.5 text-sm hover:bg-muted"
          >
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                bad ? "bg-destructive" : "bg-amber-500",
              )}
            />
            {text}
            <ChevronRightIcon className="ms-auto size-4 text-muted-foreground" />
          </Link>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export default function DashboardPage() {
  const poll = usePoll(3000, "status");
  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: getStatus,
    refetchInterval: poll,
  });
  const proxy = useProxyStatus();
  const history = useDashboardHistory();
  const readings = historyRestricted(history.error) ? undefined : history.data;
  const [focus, setFocus] = useState<HistoryFocus>();
  const chart = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const s = query.data;
  useStaggerIn(page, !!s, "[data-reveal]");

  const inspect = (selection: HistoryFocus) => {
    setFocus(selection);
    chart.current?.focus({ preventScroll: true });
    chart.current?.scrollIntoView({
      block: "start",
      behavior: prefersReducedMotion() ? "instant" : "smooth",
    });
  };

  const cardSummary = useQuery({
    queryKey: simKeys.cardSummary,
    queryFn: getCardSummary,
    staleTime: 60_000,
  });
  const cardExpDays = cardSummary.data?.expires_at
    ? daysUntil(cardSummary.data.expires_at)
    : null;
  const showExpiryAlert =
    cardSummary.data &&
    cardExpDays != null &&
    cardExpDays <= (cardSummary.data.remind_days || 15);

  return (
    <div ref={page} className="flex min-w-0 flex-col gap-3 sm:gap-4">
      {query.isError && (
        <Alert variant="destructive">
          <AlertTitle>
            {s ? t("dashboard.staleTitle") : t("dashboard.failedTitle")}
          </AlertTitle>
          <AlertDescription>{errorMessage(query.error)}</AlertDescription>
        </Alert>
      )}
      {showExpiryAlert && cardSummary.data && cardExpDays != null && (
        <Alert variant={cardExpDays < 0 ? "destructive" : "default"}>
          <CalendarClockIcon className="size-4" />
          <AlertTitle>
            {cardExpDays < 0
              ? t("dashboard.cardExpiry.expired", {
                  name:
                    cardSummary.data.alias ||
                    cardSummary.data.plan_name ||
                    t("dashboard.cardExpiry.defaultName"),
                  days: Math.abs(cardExpDays),
                })
              : t("dashboard.cardExpiry.expiring", {
                  name:
                    cardSummary.data.alias ||
                    cardSummary.data.plan_name ||
                    t("dashboard.cardExpiry.defaultName"),
                  days: cardExpDays,
                  date: cardSummary.data.expires_at,
                })}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("dashboard.cardExpiry.hint")}</span>
            <Button asChild size="xs" variant="outline">
              <Link to="/cellular/sim">
                {t("dashboard.cardExpiry.action")}
              </Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {s ? (
        <div className="grid grid-cols-1 items-start gap-4 @min-[58rem]/main:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)]">
          {/* Left Column (Primary Telemetry Heatmap): Unified 5G Cellular Hub + Wi-Fi & Clients */}
          <div className="flex min-w-0 flex-col gap-4">
            <div
              ref={chart}
              tabIndex={-1}
              data-reveal
              className="min-w-0 scroll-mt-4 outline-none"
            >
              <CellularHubCard
                s={s}
                history={readings}
                focus={focus}
                onClearFocus={() => setFocus(undefined)}
              />
            </div>
            <div data-reveal className="min-w-0">
              <ClientOverview s={s} />
            </div>
          </div>

          {/* Right Column (Control & System Heatmap): Hardware & System, Proxy, Services, 24h History, Shortcuts */}
          <div className="flex min-w-0 flex-col gap-4">
            <div data-reveal className="min-w-0">
              <SystemCard s={s} />
            </div>
            <div data-reveal className="min-w-0 empty:hidden">
              <ProxyCard
                status={proxy.isError ? undefined : proxy.data}
                at={proxy.dataUpdatedAt}
              />
            </div>
            <div data-reveal className="min-w-0">
              <ServiceList
                s={s}
                aside={
                  <div className="flex items-center gap-1.5">
                    <Health s={s} proxy={proxy} stale={query.isError} />
                    {poll && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-7 text-muted-foreground"
                        disabled={query.isFetching}
                        aria-busy={query.isFetching}
                        aria-label={t("common.action.refresh")}
                        title={t("common.action.refresh")}
                        onClick={() => void query.refetch()}
                      >
                        <RefreshCwIcon
                          className={cn(
                            "size-3.5",
                            query.isFetching && "animate-spin",
                          )}
                        />
                      </Button>
                    )}
                  </div>
                }
              />
            </div>
            <div data-reveal className="min-w-0">
              <NetworkHistory
                history={readings}
                error={history.error}
                retry={() => void history.refetch()}
                onFocus={inspect}
              />
            </div>
            <div data-reveal className="min-w-0">
              <Shortcuts />
            </div>
          </div>
        </div>
      ) : (
        query.isPending && (
          <div className="grid grid-cols-1 gap-4 @min-[58rem]/main:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
            <div className="flex flex-col gap-4">
              <Skeleton className="h-44 rounded-2xl" />
              <Skeleton className="h-56 rounded-2xl" />
              <Skeleton className="h-44 rounded-2xl" />
            </div>
            <div className="flex flex-col gap-4">
              <Skeleton className="h-48 rounded-2xl" />
              <Skeleton className="h-36 rounded-2xl" />
              <Skeleton className="h-56 rounded-2xl" />
            </div>
          </div>
        )
      )}
    </div>
  );
}
