import { useMemo, useState } from "react";
import { DataTable } from "@/components/f50/data-table";
import { PendingButton } from "@/components/f50/pending-button";
import { QueryState } from "@/components/f50/query-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLiveTopic } from "@/hooks/use-live";
import { t } from "@/i18n";
import { formatBytes, formatDuration } from "@/lib/format";
import { type TableColumn, columnHelper } from "@/lib/table";
import type { WifiStation } from "@/views/network/wifi/types";
import { useQuery } from "@tanstack/react-query";
import { EyeIcon, PencilIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { getClients, systemKeys } from "../api";
import type { Clients, ConnectedClient, Lease } from "../types";
import { clientDuration, totalClientTraffic } from "../utils";
import { ClientDetailsDialog } from "./client-details-dialog";
import { ClientLimitDialog } from "./client-limit-dialog";

const st = columnHelper<ConnectedClient>();
const ipColumn = st.accessor((client) => client.ip ?? "", {
  id: "ip",
  header: () => t("system.overview.clients.col.ip"),
  cell: (c) => <span className="tabular-nums">{c.getValue() || "—"}</span>,
});

const stationColumns: TableColumn<ConnectedClient>[] = [
  st.accessor((r) => r.host ?? "", {
    id: "host",
    header: () => t("system.overview.clients.col.name"),
    cell: (c) => (
      <div className="flex flex-col gap-1">
        <span>{c.getValue() || "—"}</span>
        <span className="text-xs text-muted-foreground">
          {t(`system.overview.clients.connection.${c.row.original.connection}`)}
        </span>
      </div>
    ),
  }),
  ipColumn,
  st.accessor("mac", {
    header: "MAC",
    cell: (c) => <span className="tabular-nums">{c.getValue()}</span>,
  }),
  st.accessor("signal", {
    header: () => t("system.overview.clients.col.signal"),
    sortUndefined: "last",
    cell: (c) => (c.getValue() == null ? "—" : `${c.getValue()} dBm`),
  }),
  st.accessor((r) => r.tx ?? "", {
    id: "tx",
    header: () => t("system.overview.clients.col.tx"),
    enableSorting: false,
    cell: (c) => c.getValue() || "—",
  }),
  st.accessor((r) => r.rx ?? "", {
    id: "rx",
    header: () => t("system.overview.clients.col.rx"),
    enableSorting: false,
    cell: (c) => c.getValue() || "—",
  }),
  st.accessor("conn_min", {
    header: () => t("system.overview.clients.col.connected"),
    cell: (c) => clientDuration(c.getValue()),
  }),
];

const trafficColumn = st.accessor(totalClientTraffic, {
  id: "traffic",
  header: () => t("system.overview.clients.traffic.title"),
  sortUndefined: "last",
  cell: (c) => {
    const traffic = c.row.original.traffic;
    if (!traffic) return "—";
    return (
      <div className="flex flex-col gap-0.5 tabular-nums">
        <span className="font-medium">{formatBytes(c.getValue())}</span>
        <span className="text-xs text-muted-foreground">
          {t("system.overview.clients.traffic.upload", {
            size: formatBytes(traffic.upload_bytes),
          })}
          {" · "}
          {t("system.overview.clients.traffic.download", {
            size: formatBytes(traffic.download_bytes),
          })}
        </span>
      </div>
    );
  },
});

const ls = columnHelper<Lease>();
const leaseColumns: TableColumn<Lease>[] = [
  ls.accessor((r) => r.host ?? "", {
    id: "host",
    header: () => t("system.overview.clients.col.name"),
    cell: (c) => c.getValue() || "—",
  }),
  ls.accessor("ip", {
    header: () => t("system.overview.clients.col.ip"),
    cell: (c) => <span className="tabular-nums">{c.getValue()}</span>,
  }),
  ls.accessor("mac", {
    header: "MAC",
    cell: (c) => <span className="tabular-nums">{c.getValue()}</span>,
  }),
  ls.accessor("left", {
    header: () => t("system.overview.clients.col.left"),
    cell: (c) =>
      c.getValue() > 0 ? (
        formatDuration(c.getValue())
      ) : (
        <Badge variant="outline">{t("system.overview.clients.expired")}</Badge>
      ),
  }),
];

/** Connected LAN devices, their limits and the DHCP leases (admin access). */
export function ClientsCard({
  compact = false,
  wifiClients,
}: {
  compact?: boolean;
  wifiClients?: WifiStation[];
}) {
  const query = useQuery({
    queryKey: systemKeys.clients,
    queryFn: getClients,
    refetchInterval: 15_000,
  });
  const [filter, setFilter] = useState("");
  const [dialog, setDialog] = useState<{
    kind: "details" | "edit";
    client: ConnectedClient;
  } | null>(null);
  const limits = query.data?.limits;
  const columns = useMemo<TableColumn<ConnectedClient>[]>(() => {
    if (compact) {
      return [
        st.accessor((client) => client.host || client.mac, {
          id: "device",
          header: () => t("system.overview.clients.col.name"),
          cell: (c) => {
            const client = c.row.original;
            const name = c.getValue();
            return (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="max-w-24 justify-start px-0 font-semibold @xs:max-w-32 @sm:max-w-40"
                aria-label={`${t("common.action.edit")} ${name}`}
                aria-haspopup="dialog"
                disabled={!limits}
                onClick={() => setDialog({ kind: "edit", client })}
              >
                <span className="min-w-0 truncate">{name}</span>
              </Button>
            );
          },
        }),
        ipColumn,
        st.accessor("conn_min", {
          header: () => t("system.overview.clients.col.connected"),
          cell: (c) => {
            const minutes = c.getValue();
            if (minutes == null) return "—";
            return (
              <Badge
                variant="outline"
                className="bg-emerald-500/12 text-emerald-800 tabular-nums dark:text-emerald-300"
              >
                {clientDuration(minutes)}
              </Badge>
            );
          },
        }),
        st.accessor(totalClientTraffic, {
          id: "traffic",
          header: () => t("system.overview.clients.traffic.title"),
          sortUndefined: "last",
          cell: (c) => {
            const total = c.getValue();
            if (total == null) return "—";
            return (
              <Badge variant="outline" className="bg-primary/12 tabular-nums">
                {formatBytes(total)}
              </Badge>
            );
          },
        }),
        st.display({
          id: "actions",
          header: () => t("network.shared.actions"),
          cell: ({ row: { original: client } }) => {
            const name = client.host || client.mac;
            const details = t("system.overview.clients.details.open");
            const edit = t("common.action.edit");
            return (
              <div className="flex items-center gap-1">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`${details} ${name}`}
                      aria-haspopup="dialog"
                      onClick={() => setDialog({ kind: "details", client })}
                    >
                      <EyeIcon aria-hidden />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{details}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-xs"
                      aria-label={`${edit} ${name}`}
                      aria-haspopup="dialog"
                      disabled={!limits}
                      onClick={() => setDialog({ kind: "edit", client })}
                    >
                      <PencilIcon aria-hidden />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{edit}</TooltipContent>
                </Tooltip>
              </div>
            );
          },
        }),
      ];
    }
    const base = [...stationColumns, trafficColumn];
    if (!limits) return base;
    return [
      ...base,
      st.display({
        id: "limits",
        header: () => t("system.overview.clients.limits.title"),
        cell: ({ row: { original: client } }) => {
          const limit = limits[client.mac];
          const capped = !!limit?.cap_bytes;
          const exceeded = capped && limit.used_bytes >= limit.cap_bytes;
          const rate = (value?: number) =>
            value
              ? `${value / 1_000} Mbps`
              : t("system.overview.clients.limits.unlimited");
          return (
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col items-start gap-1 whitespace-nowrap text-xs tabular-nums">
                <span>
                  {t("system.overview.clients.limits.cap")}{" "}
                  {capped
                    ? `${formatBytes(limit.used_bytes)} / ${formatBytes(limit.cap_bytes)}`
                    : t("system.overview.clients.limits.unlimited")}
                </span>
                <span>
                  ↑ {rate(limit?.upload_kbps)} · ↓ {rate(limit?.download_kbps)}
                </span>
                {exceeded && (
                  <Badge variant="outline">
                    {t("system.overview.clients.limits.reached")}
                  </Badge>
                )}
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setDialog({ kind: "edit", client })}
              >
                {t("common.action.edit")}
              </Button>
            </div>
          );
        },
      }),
    ];
  }, [compact, limits]);
  const renderConnected = (data?: Clients) => {
    const connected =
      data?.connected ??
      data?.wifi.map((s) => ({ ...s, connection: "wifi" as const })) ??
      [];
    const devices = new Map(connected.map((client) => [client.mac, client]));
    // The dashboard can show hotspot stations immediately from its live status.
    for (const { mac, ip, name } of wifiClients ?? []) {
      const key = mac.toLowerCase();
      const known = devices.get(key);
      devices.set(key, {
        connection: "wifi",
        mac: key,
        ip: ip || known?.ip || null,
        host: name || known?.host || null,
        signal: known?.signal ?? null,
        tx: known?.tx ?? null,
        rx: known?.rx ?? null,
        conn_min: known?.conn_min ?? null,
      });
    }
    return (
      <div className="space-y-3">
        {data?.limits_active === false && (
          <Alert variant="destructive">
            <AlertDescription>
              {t("system.overview.clients.limits.unavailable")}
            </AlertDescription>
          </Alert>
        )}
        {data?.traffic === null && (
          <p className="text-xs text-muted-foreground">
            {t("system.overview.clients.traffic.unavailable")}
          </p>
        )}
        <DataTable
          compact={compact}
          data={[...devices.values()].map((client) => ({
            ...client,
            traffic: data?.traffic?.[client.mac],
          }))}
          columns={columns}
          getRowId={(r) => r.mac}
          filter={filter}
          empty={t("system.overview.clients.emptyConnected")}
        />
      </div>
    );
  };
  // the list refreshes itself every 15 s; a manual refresh only while the page is not live
  const live = useLiveTopic("system");
  return (
    <Card
      size={compact ? "sm" : "default"}
      className={compact ? "@container" : undefined}
    >
      <CardHeader>
        <CardTitle>{t("system.overview.clients.title")}</CardTitle>
        {!compact && (
          <CardDescription>
            {t("system.overview.clients.description")}
          </CardDescription>
        )}
        {!live && (
          <CardAction>
            <PendingButton
              size="sm"
              variant="outline"
              pending={query.isFetching}
              onClick={() => query.refetch()}
            >
              <RefreshCwIcon data-icon="inline-start" />
              {t("common.action.refresh")}
            </PendingButton>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {compact && wifiClients?.length ? (
          renderConnected(query.data)
        ) : (
          <QueryState query={query} skeletonRows={compact ? 1 : 4}>
            {(data) =>
              compact ? (
                renderConnected(data)
              ) : (
                <Tabs defaultValue="connected" className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <TabsList>
                      <TabsTrigger value="connected">
                        {t("system.overview.clients.connectedTab", {
                          n: data.connected?.length ?? data.wifi.length,
                        })}
                      </TabsTrigger>
                      <TabsTrigger value="leases">
                        {t("system.overview.clients.leasesTab", {
                          n: data.leases.length,
                        })}
                      </TabsTrigger>
                    </TabsList>
                    <InputGroup className="w-full sm:w-56">
                      <InputGroupInput
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        placeholder={t("system.overview.clients.filterPlaceholder")}
                        aria-label={t("system.overview.clients.filterLabel")}
                      />
                      <InputGroupAddon>
                        <SearchIcon />
                      </InputGroupAddon>
                    </InputGroup>
                  </div>
                  <TabsContent value="connected">
                    {renderConnected(data)}
                  </TabsContent>
                  <TabsContent value="leases">
                    <DataTable
                      data={data.leases}
                      columns={leaseColumns}
                      getRowId={(r) => `${r.mac}-${r.ip}`}
                      filter={filter}
                      empty={t("system.overview.clients.emptyLeases")}
                    />
                  </TabsContent>
                </Tabs>
              )
            }
          </QueryState>
        )}
        {dialog?.kind === "details" && (
          <ClientDetailsDialog
            client={dialog.client}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog?.kind === "edit" && (
          <ClientLimitDialog
            client={dialog.client}
            limit={limits?.[dialog.client.mac]}
            onClose={() => setDialog(null)}
            onSaved={() => void query.refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
