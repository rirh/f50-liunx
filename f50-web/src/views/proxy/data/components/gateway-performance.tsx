import { Group, Row } from "@/components/f50/grouped-list";
import { t } from "@/i18n";
import { formatClock, rateText } from "../../lib/format";
import { useDelayHistory } from "../../lib/rates";
import type { ConnectionsSnapshot } from "../../queries";
import type { Conn, ProxyStatus } from "../../types";

type Speed = { up: number; down: number };

function add(sum: Speed, rate?: Speed) {
  if (rate) {
    sum.up += rate.up;
    sum.down += rate.down;
  }
}

function summarize(snapshot: ConnectionsSnapshot, since: number) {
  const devices = new Map<string, Speed>();
  const protocols = {
    tcp: { up: 0, down: 0 },
    udp: { up: 0, down: 0 },
  };
  const video = { tcp: 0, quic: 0 };
  let hasVideo = false;
  const failures = { dns: 0, udp: 0, dial: 0, transfer: 0, no_reply: 0, other: 0 };
  const fake = new Map<string, number>();
  let closed = 0;

  function count(c: Conn) {
    if (c.end && c.end < since) return;
    if (c.end && c.outbound !== "block") {
      closed++;
      if (c.failure_stage || c.error) {
        const stage = c.failure_stage ?? "";
        if (Object.hasOwn(failures, stage))
          failures[stage as keyof typeof failures]++;
        else failures.other++;
        // A cached synthetic address is a clue, not proof of a DNS failure.
        if (/^198\.18\.\d+\.\d+$/.test(c.ip || c.host)) {
          const key = `${c.source || "—"} → :${c.port}`;
          fake.set(key, (fake.get(key) ?? 0) + 1);
        }
      }
    }
    if (c.outbound !== "proxy" && !c.outbound.startsWith("node:")) return;
    const rate = snapshot.rates.get(c.id);
    if (c.end && !rate) return;
    if (c.network === "tcp" || c.network === "udp")
      add(protocols[c.network], rate);
    const source = c.source || "—";
    const total = devices.get(source) ?? { up: 0, down: 0 };
    add(total, rate);
    devices.set(source, total);
    if (/(^|\.)googlevideo\.com\.?$/i.test(c.host)) {
      hasVideo = true;
      if (c.network === "tcp") video.tcp += rate?.down ?? 0;
      else if (c.protocol === "quic") video.quic += rate?.down ?? 0;
    }
  }
  snapshot.active.forEach(count);
  snapshot.closed.forEach(count);
  return {
    protocols,
    video,
    hasVideo,
    failures,
    closed,
    devices: [...devices].sort(([, a], [, b]) => b.down + b.up - a.down - a.up),
    fake: [...fake].sort(([, a], [, b]) => b - a),
  };
}

function SpeedRow({ name, speed }: { name: string; speed: Speed }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2 text-xs tabular-nums sm:text-sm">
      <span className="truncate select-text" title={name}>{name}</span>
      <span className="text-primary">↓ {rateText(speed.down)}</span>
      <span className="text-muted-foreground">↑ {rateText(speed.up)}</span>
    </div>
  );
}

export function ConnectionBreakdown({
  snapshot,
  since,
  reportsFailures,
}: {
  snapshot: ConnectionsSnapshot;
  since: number | null;
  reportsFailures: boolean;
}) {
  const stats = summarize(snapshot, (since ?? 0) * 1000);
  const stages = (Object.keys(stats.failures) as (keyof typeof stats.failures)[])
    .filter((stage) => stats.failures[stage] > 0);
  return (
    <>
      <Group title={t("proxy.data.metrics.protocol")}>
        <SpeedRow name="TCP" speed={stats.protocols.tcp} />
        <SpeedRow name="UDP" speed={stats.protocols.udp} />
        {stats.hasVideo && (
          <Row label={t("proxy.data.metrics.video")} wrap>
            TCP {rateText(stats.video.tcp)} · QUIC {rateText(stats.video.quic)}
          </Row>
        )}
      </Group>
      {stats.devices.length > 0 && (
        <Group title={t("proxy.data.metrics.sources")}>
          <div className="max-h-56 divide-y divide-border/60 overflow-y-auto">
            {stats.devices.map(([name, speed]) => (
              <SpeedRow key={name} name={name} speed={speed} />
            ))}
          </div>
        </Group>
      )}
      {stats.closed > 0 && (
        <Group title={t("proxy.data.metrics.closed", { count: stats.closed })}>
          {stages.length === 0 && (
            <p className="p-3 text-sm text-muted-foreground">
              {reportsFailures
                ? t("proxy.data.metrics.none")
                : t("proxy.data.metrics.unavailable")}
            </p>
          )}
          {stages.map((stage) => (
            <Row key={stage} label={t(`proxy.data.metrics.failure.${stage}`)}>
              {stats.failures[stage]}
            </Row>
          ))}
          {stats.fake.length > 0 && (
            <div className="max-h-44 overflow-y-auto px-3 py-2 text-xs">
              <p className="mb-1 text-muted-foreground">{t("proxy.data.metrics.fake")}</p>
              {stats.fake.map(([key, count]) => (
                <div key={key} className="flex justify-between gap-2 py-1 tabular-nums">
                  <span className="break-all select-text">{key}</span>
                  <span>{count}</span>
                </div>
              ))}
            </div>
          )}
        </Group>
      )}
    </>
  );
}

export function GatewayPerformance({ status }: { status: ProxyStatus }) {
  const delays = useDelayHistory();
  const max = Math.max(1, ...delays.map((d) => d.ms));
  const g = status.gateway;
  const delay = status.health?.node_ok && status.health.delay_ms;
  return (
    <Group title={t("proxy.data.metrics.gateway")}>
      <Row label={t("proxy.data.metrics.delay")}>{delay ? `${delay} ms` : "—"}</Row>
      {delays.length > 0 && (
        <div className="flex items-end gap-1 overflow-x-auto px-3 py-2">
          {delays.map(({ at, ms }) => (
            <div key={at} className="min-w-6 flex-1 text-center" title={formatClock(at)}>
              <span className="text-[10px] tabular-nums">{ms}</span>
              <div className="mx-auto max-w-6 rounded-sm bg-primary/60" style={{ height: 36 * ms / max }} />
            </div>
          ))}
        </div>
      )}
      {status.health?.stream_blocked != null && (
        <Row label={t("proxy.data.metrics.streamBlocked")}>
          {status.health.stream_blocked}
        </Row>
      )}
      <Row label={t("proxy.data.metrics.queue")}>{g?.queue_drops}</Row>
      <Row label={t("proxy.data.metrics.budget")}>{g?.budget_drops}</Row>
      <Row label={t("proxy.data.metrics.flows")}>{g?.flow_drops}</Row>
      {g?.youtube_tcp && (
        <Row label={t("proxy.data.metrics.blocks")}>{g.quic_blocks}</Row>
      )}
    </Group>
  );
}
