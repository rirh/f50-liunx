import type {
  ClientRate,
  Clients,
  ClientTraffic,
  ConnectedClient,
} from "@/views/system/overview/types";
import type { WifiInfo } from "../types";

export const METRICS = ["rate", "day", "total"] as const;
export type Sort = (typeof METRICS)[number];

export interface ClientRow {
  mac: string;
  name: string;
  live?: ConnectedClient;
  rates?: ClientRate;
  rate?: number;
  day?: number;
  total?: number;
}

const sum = (usage?: ClientTraffic) =>
  usage && usage.download_bytes + usage.upload_bytes;

/** The public hotspot snapshot updates faster than the administrative clients list. */
export function onlineClients(data?: Clients, wifi?: WifiInfo) {
  const connected =
    data?.connected ??
    data?.wifi.map((c) => ({ ...c, connection: "wifi" as const })) ??
    [];
  const clients = new Map<string, ConnectedClient>();
  for (const client of connected) {
    // In uplink mode the station dump can contain our upstream AP.
    if (client.connection === "wifi" && wifi && (!wifi.enabled || wifi.client_mode)) continue;
    const mac = client.mac.toLowerCase();
    clients.set(mac, { ...client, mac, traffic: data?.traffic?.[mac] });
  }
  if (wifi?.enabled && !wifi.client_mode) {
    for (const station of wifi.clients) {
      const mac = station.mac.toLowerCase();
      const known = clients.get(mac);
      if (known?.connection === "wifi") continue;
      clients.set(mac, {
        mac,
        host: station.name || known?.host || null,
        ip: station.ip || known?.ip || null,
        signal: null,
        conn_min: null,
        tx: null,
        rx: null,
        connection: "wifi",
        traffic: data?.traffic?.[mac],
      });
    }
  }
  return [...clients.values()];
}

export function rankedClients(
  clients: ConnectedClient[],
  sort: Sort,
  data?: Clients,
) {
  const recent = data?.traffic_window;
  const rows: ClientRow[] = clients.map((live) => {
    const { mac } = live;
    const rates = recent?.rates?.[mac];
    return {
      mac,
      name: live.host || mac,
      live,
      rates,
      rate: rates && rates.download_bytes_s + rates.upload_bytes_s,
      day: sum(recent?.day?.[mac]),
      total: sum(live.traffic),
    };
  });
  if (sort === "day" && recent?.day) {
    const online = new Set(clients.map((c) => c.mac));
    const names = new Map(
      data?.leases.map((l) => [l.mac.toLowerCase(), l.host] as const),
    );
    for (const [mac, traffic] of Object.entries(recent.day)) {
      const day = sum(traffic);
      if (!online.has(mac) && day) {
        rows.push({ mac, name: names.get(mac) || mac, day });
      }
    }
  }
  return rows.sort(
    (a, b) =>
      (b[sort] ?? -1) - (a[sort] ?? -1) || a.name.localeCompare(b.name),
  );
}

// Hotspot RSSI in dBm, separate from the modem's RSRP and SINR.
export function wifiQuality(signal: number | null) {
  if (signal == null || !Number.isFinite(signal) || signal >= 0) return "unknown";
  if (signal >= -67) return "good";
  return signal >= -75 ? "fair" : "weak";
}
