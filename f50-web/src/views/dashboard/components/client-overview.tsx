import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { errorMessage, formatBytes, formatRate } from "@/lib/format";
import { ApiError } from "@/lib/ubus";
import { cn } from "@/lib/utils";
import { getClients, systemKeys } from "@/views/system/overview/api";
import { ClientDetailsDialog } from "@/views/system/overview/components/client-details-dialog";
import { ClientLimitDialog } from "@/views/system/overview/components/client-limit-dialog";
import type { ConnectedClient } from "@/views/system/overview/types";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRightIcon,
  Gamepad2Icon,
  LaptopIcon,
  MonitorIcon,
  PencilIcon,
  SmartphoneIcon,
  TabletIcon,
  TvIcon,
  WifiIcon,
} from "lucide-react";
import {
  type ClientRow,
  onlineClients,
  rankedClients,
  wifiQuality,
} from "./client-stats";
import type { DashboardStatus, WifiInfo } from "../types";

const PREVIEW = 6;
const RSSI_MIN = -90;
const RSSI_MAX = -30;
const RSSI_TICKS = [-90, -80, -70, -60, -50, -40, -30];

const restricted = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "forbidden" || error.code === "unauthorized");

function deviceVisual({ name }: ClientRow) {
  if (
    /iphone|android|phone|pixel|xiaomi|redmi|huawei|honor|oppo|vivo|oneplus|samsung|galaxy|meizu|iqoo|realme|手机/i.test(
      name,
    )
  ) {
    return {
      Icon: SmartphoneIcon,
      bg: "bg-indigo-500/10 text-indigo-600 dark:bg-indigo-400/15 dark:text-indigo-300",
    };
  }
  if (/ipad|tablet|matepad|\bpad\b|平板/i.test(name)) {
    return {
      Icon: TabletIcon,
      bg: "bg-violet-500/10 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300",
    };
  }
  if (
    /macbook|mac|m[1-5](?:pro|max|ultra)|laptop|thinkpad|notebook|mbp|mba|surface|xps|zenbook|matebook|笔记本/i.test(
      name,
    )
  ) {
    return {
      Icon: LaptopIcon,
      bg: "bg-sky-500/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
    };
  }
  if (/playstation|ps[45]|xbox|switch|steam/i.test(name)) {
    return {
      Icon: Gamepad2Icon,
      bg: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    };
  }
  if (/tv|appletv|电视|投影/i.test(name)) {
    return {
      Icon: TvIcon,
      bg: "bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
    };
  }
  return {
    Icon: MonitorIcon,
    bg: "bg-muted text-foreground/75",
  };
}

/** Optional -90..-30 dBm signal density axis, rendered only when stations report RSSI. */
function SignalDensityBar({
  wifi,
  clients,
  details,
}: {
  wifi?: WifiInfo;
  clients: ConnectedClient[];
  details: (client: ConnectedClient) => void;
}) {
  const off = wifi && (!wifi.enabled || wifi.client_mode);
  if (off) return null;
  const sampledStations = clients.filter(
    (c) =>
      c.connection === "wifi" &&
      c.signal != null &&
      Number.isFinite(c.signal) &&
      c.signal < 0,
  );
  if (!sampledStations.length) return null;

  return (
    <div className="border-b border-border/50 pb-2.5">
      <div className="relative py-1.5">
        <div
          className="h-1.5 w-full rounded-full opacity-90"
          style={{
            background:
              "linear-gradient(90deg, #EF4444 0%, #F97316 25%, #EAB308 42%, #22C55E 62%, #16A34A 100%)",
          }}
        />
        {sampledStations.map((station) => {
          const rssi = station.signal!;
          const clamped = Math.max(RSSI_MIN, Math.min(RSSI_MAX, rssi));
          const pct = ((clamped - RSSI_MIN) / (RSSI_MAX - RSSI_MIN)) * 100;
          const q = wifiQuality(rssi);
          const ring =
            q === "good"
              ? "border-emerald-600 dark:border-emerald-400"
              : q === "fair"
                ? "border-amber-500"
                : "border-red-500";
          return (
            <Tooltip key={station.mac}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => details(station)}
                  style={{ left: `${pct}%` }}
                  aria-label={`${station.host || station.mac} ${rssi} dBm`}
                  className={cn(
                    "absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-card shadow-xs transition-transform hover:z-10 hover:scale-125 focus-visible:ring-2 focus-visible:ring-ring",
                    ring,
                  )}
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="text-2xs tabular-nums">
                <div className="font-semibold">
                  {station.host || station.mac}
                </div>
                <div>
                  {rssi} dBm
                  {(station.tx || station.rx) &&
                    ` · ${station.tx ?? "—"} / ${station.rx ?? "—"}`}
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
        {RSSI_TICKS.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
    </div>
  );
}

function Connection({
  client,
  wifi,
}: {
  client?: ConnectedClient;
  wifi?: WifiInfo;
}) {
  if (!client) return t("common.state.offline");
  const band =
    client.connection === "wifi" && wifi && !wifi.client_mode
      ? `${wifi.band} GHz`
      : t(`system.overview.clients.connection.${client.connection}`);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{band}</span>
      {wifiQuality(client.signal) !== "unknown" && (
        <span
          className={cn(
            "font-medium whitespace-nowrap tabular-nums",
            wifiQuality(client.signal) === "weak"
              ? "text-orange-700 dark:text-orange-300"
              : "text-emerald-700 dark:text-emerald-400",
          )}
        >
          {client.signal} dBm
        </span>
      )}
    </span>
  );
}

type Dialog = { kind: "details" | "edit"; client: ConnectedClient };

const columns =
  "grid grid-cols-[minmax(0,1fr)_auto_1.75rem] items-center gap-2.5 @xl:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)_minmax(0,0.75fr)_minmax(0,1.1fr)_5.25rem_1.75rem]";

function ClientLine({
  row,
  share,
  wifi,
  edit,
  open,
}: {
  row: ClientRow;
  share: number | null;
  wifi?: WifiInfo;
  edit: boolean;
  open: (dialog: Dialog) => void;
}) {
  const { live, name } = row;
  const { Icon, bg } = deviceVisual(row);
  const labelNode = live ? (
    <button
      type="button"
      className="block max-w-full truncate font-medium text-foreground hover:text-primary hover:underline"
      aria-label={`${t("system.overview.clients.details.open")} ${name}`}
      aria-haspopup="dialog"
      onClick={() => open({ kind: "details", client: live })}
    >
      {name}
    </button>
  ) : (
    <span className="block truncate text-muted-foreground">{name}</span>
  );

  return (
    <li className={cn(columns, "min-w-0 py-2 text-xs tabular-nums")}>
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg",
            bg,
          )}
        >
          <Icon className="size-3.5" aria-hidden />
        </span>
        <div className="min-w-0">
          <div className="text-xs leading-snug">{labelNode}</div>
          <div className="truncate text-2xs text-muted-foreground @xl:hidden">
            {live?.ip ?? t("common.state.offline")}
          </div>
        </div>
      </div>

      <div className="hidden truncate text-muted-foreground @xl:block">
        {live?.ip ?? "—"}
      </div>

      <div className="hidden truncate text-muted-foreground @xl:block">
        <Connection client={live} wifi={wifi} />
      </div>

      <div className="hidden text-right @xl:block">
        {row.rates ? (
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <span className="text-[#16A34A] dark:text-[#4ADE80]">
              ↓ {formatRate(row.rates.download_bytes_s)}
            </span>
            <span className="text-[#1677FF] dark:text-[#60A5FA]">
              ↑ {formatRate(row.rates.upload_bytes_s)}
            </span>
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </div>

      <div className="text-right font-medium whitespace-nowrap">
        {formatBytes(row.total)}
        {share != null && (
          <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
            <span
              className="h-1 w-7 overflow-hidden rounded-full bg-muted"
              aria-hidden
            >
              <span
                className="block h-full bg-primary"
                style={{ width: `${share}%` }}
              />
            </span>
            {Math.round(share)}%
          </div>
        )}
      </div>

      <div className="flex justify-end">
        {live && edit && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7"
            aria-haspopup="dialog"
            title={t("dashboardClients.limit")}
            aria-label={`${t("dashboardClients.limit")} ${name}`}
            onClick={() => open({ kind: "edit", client: live })}
          >
            <PencilIcon aria-hidden className="size-3.5 text-muted-foreground" />
          </Button>
        )}
      </div>
    </li>
  );
}

export function ClientOverview({ s }: { s: DashboardStatus }) {
  const query = useQuery({
    queryKey: systemKeys.clients,
    queryFn: getClients,
    refetchInterval: (q) => (restricted(q.state.error) ? false : 15_000),
  });
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const data = query.isError ? undefined : query.data;
  const wifi = s.wifi?.ok ? s.wifi.data : undefined;
  const off = wifi && (!wifi.enabled || wifi.client_mode);
  const online = onlineClients(data, wifi);
  const rows = rankedClients(online, "total", data);
  const showShare = rows.every((row) => row.total != null);
  const sum = showShare ? rows.reduce((n, row) => n + (row.total ?? 0), 0) : 0;

  return (
    <section className="@container flex min-w-0 flex-col gap-2.5 rounded-2xl bg-card p-4 text-card-foreground">
      {/* Compact single-row header merging Wi-Fi hotspot info + online count + management link */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/network/wifi"
            className="inline-flex items-center gap-1 text-sm font-semibold hover:text-primary"
          >
            {t("dashboardClients.wifi")}
            <ChevronRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
          </Link>
          {wifi && !off && (
            <span className="rounded-[5px] bg-foreground/[0.05] px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
              {wifi.band} GHz
              {wifi.channel_live != null && ` · CH ${wifi.channel_live}`}
            </span>
          )}
          {wifi?.ssid && !off && (
            <span className="text-xs text-muted-foreground">{wifi.ssid}</span>
          )}
          {off && (
            <span className="text-xs text-muted-foreground">
              {t(
                wifi?.client_mode
                  ? "dashboard.wifi.clientMode"
                  : "dashboard.wifi.off",
              )}
            </span>
          )}
          {data && (
            <span className="text-xs text-muted-foreground tabular-nums">
              · {t("dashboardClients.connected", { count: online.length })}
            </span>
          )}
        </div>

        <Link
          to="/system/overview"
          className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
        >
          {t("dashboardClients.management")}
          <ChevronRightIcon className="size-3.5" aria-hidden />
        </Link>
      </div>

      {/* Conditional RSSI signal density bar (only when stations actually report signal) */}
      <SignalDensityBar
        wifi={wifi}
        clients={online}
        details={(client) => setDialog({ kind: "details", client })}
      />

      {query.isPending && <Skeleton className="h-16 w-full rounded-xl" />}
      {query.isError && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {restricted(query.error)
            ? t("dashboardClients.restricted")
            : errorMessage(query.error)}
          <Button
            variant="outline"
            size="xs"
            onClick={() => void query.refetch()}
          >
            {t("common.action.retry")}
          </Button>
        </div>
      )}
      {query.isError && online.length > 0 && (
        <ul className="divide-y divide-border/60 text-xs">
          {online.map((station) => (
            <li key={station.mac} className="flex items-center gap-2 py-2">
              <WifiIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{station.host || station.mac}</span>
              <span className="ms-auto text-muted-foreground tabular-nums">
                {station.ip}
              </span>
            </li>
          ))}
        </ul>
      )}

      {data && (
        <>
          {data.limits_active === false && (
            <p className="text-xs text-destructive">
              {t("system.overview.clients.limits.unavailable")}
            </p>
          )}
          {data.traffic === null && (
            <p className="text-xs text-muted-foreground">
              {t("system.overview.clients.traffic.unavailable")}
            </p>
          )}
          {rows.length ? (
            <div>
              <div
                className={cn(
                  columns,
                  "border-b border-border/60 pb-1.5 text-2xs font-medium text-muted-foreground",
                )}
              >
                <span>{t("system.overview.clients.col.name")}</span>
                <span className="hidden @xl:block">IP</span>
                <span className="hidden @xl:block">
                  {t("dashboard.console.signalBand")}
                </span>
                <span className="hidden text-right @xl:block">
                  {t("dashboardClients.rate")}
                </span>
                <span className="text-right">
                  {t("dashboardClients.total")}
                </span>
                <span />
              </div>
              <ul className="divide-y divide-border/50">
                {(expanded ? rows : rows.slice(0, PREVIEW)).map((row) => (
                  <ClientLine
                    key={row.mac}
                    row={row}
                    share={
                      sum && row.total != null ? (row.total / sum) * 100 : null
                    }
                    wifi={wifi}
                    edit={!!data.limits}
                    open={setDialog}
                  />
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("system.overview.clients.emptyConnected")}
            </p>
          )}
          {rows.length > PREVIEW && (
            <div>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded
                  ? t("dashboardClients.collapse")
                  : t("dashboardClients.seeAll", { count: rows.length })}
              </Button>
            </div>
          )}
        </>
      )}

      {data && dialog?.kind === "details" && (
        <ClientDetailsDialog
          client={dialog.client}
          onClose={() => setDialog(null)}
        />
      )}
      {data?.limits && dialog?.kind === "edit" && (
        <ClientLimitDialog
          client={dialog.client}
          limit={data.limits[dialog.client.mac]}
          onClose={() => setDialog(null)}
          onSaved={() => void query.refetch()}
        />
      )}
    </section>
  );
}
