import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Card } from "@/components/ui/card";
import { SweepShine } from "@/components/ui/sweep-shine";
import { Switch } from "@/components/ui/switch";
import { prefersReducedMotion } from "@/hooks/use-motion";
import { t } from "@/i18n";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAtomValue } from "jotai";
import { ChevronRightIcon, GaugeIcon, PlugIcon } from "lucide-react";
import { animate } from "motion/react";
import { EgressDetails } from "./egress-details";
import { NodeFlag } from "./node-flag";
import { routingHint, routingLabel, ROUTINGS } from "../lib/configs";
import { plainName } from "../lib/country";
import {
  allNodes,
  clockDuration,
  formatAge,
  latencyTone,
  rateText,
  TONE,
} from "../lib/format";
import { type Rate, useRates } from "../lib/rates";
import { useEgress, useProbe, useProxyStatus, useSetProxy } from "../queries";
import { foldedAtom, type Latency, latencyAtom } from "../store";
import type { Profile, Routing } from "../types";

/**
 * A smooth path through points one unit apart from `x0`: monotone cubic segments (Fritsch–Carlson, as d3's
 * curveMonotoneX), so the curve never swings past its neighbours or below the baseline.
 */
function smoothPath(ys: number[], x0: number): string {
  const n = ys.length;
  if (n < 2) return "";
  const d = ys.slice(1).map((y, i) => y - ys[i]);
  const m = ys.map((_, i) => {
    if (i === 0) return d[0];
    if (i === n - 1) return d[n - 2];
    const a = d[i - 1];
    const b = d[i];
    return a * b <= 0
      ? 0
      : Math.sign(a) *
          Math.min(Math.abs(a), Math.abs(b), Math.abs(a + b) / 4) *
          2;
  });
  let p = `M${x0},${ys[0]}`;
  for (let i = 0; i < n - 1; i++) {
    const x = x0 + i;
    p += `C${x + 1 / 3},${ys[i] + m[i] / 3},${x + 2 / 3},${ys[i + 1] - m[i + 1] / 3},${x + 1},${ys[i + 1]}`;
  }
  return p;
}

const SPARK_W = 60;
const SPARK_H = 20;

/**
 * The last minute of traffic as a smooth area chart inside the live traffic panel: each new sample slides in
 * from the right with GSAP while the scale eases to the new peak.
 */
function Sparkline({ rates }: { rates: Rate[] }) {
  const gradId = useId();
  const area = useRef<SVGPathElement>(null);
  const down = useRef<SVGPathElement>(null);
  const up = useRef<SVGPathElement>(null);
  const view = useRef({ shift: 0, max: 0 });
  const data = useRef(rates);
  const lastT = useRef<number | null>(null);

  const shiftAnim = useRef<{ stop: () => void } | null>(null);
  const maxAnim = useRef<{ stop: () => void } | null>(null);

  useLayoutEffect(() => {
    const prevT = lastT.current;
    const latest = rates.at(-1)?.t ?? null;
    data.current = rates;
    lastT.current = latest;
    const v = view.current;
    const peak = Math.max(1, ...rates.map((r) => Math.max(r.down, r.up)));

    const draw = () => {
      const rs = data.current;
      const el = [area.current, down.current, up.current];
      if (rs.length < 2 || el.some((e) => !e)) return;
      const max = Math.max(1, v.max);
      const y = (n: number) =>
        SPARK_H - (Math.min(n, max) / max) * (SPARK_H - 3);
      const x0 = SPARK_W - (rs.length - 1) + v.shift;
      const dl = smoothPath(
        rs.map((r) => y(r.down)),
        x0,
      );
      area.current!.setAttribute(
        "d",
        `${dl}L${x0 + rs.length - 1},${SPARK_H}L${x0},${SPARK_H}Z`,
      );
      down.current!.setAttribute("d", dl);
      up.current!.setAttribute(
        "d",
        smoothPath(
          rs.map((r) => y(r.up)),
          x0,
        ),
      );
    };

    if (prefersReducedMotion() || prevT == null || v.max === 0) {
      shiftAnim.current?.stop();
      maxAnim.current?.stop();
      v.shift = 0;
      v.max = peak;
      draw();
      return;
    }
    if (latest != null && latest !== prevT) {
      const gap = Math.min(5, Math.max(0.5, (latest - prevT) / 1000));
      shiftAnim.current?.stop();
      v.shift += 1;
      shiftAnim.current = animate(v.shift, 0, {
        duration: gap,
        ease: "linear",
        onUpdate: (latestShift) => {
          v.shift = latestShift;
          draw();
        },
      });
    }
    maxAnim.current?.stop();
    maxAnim.current = animate(v.max, peak, {
      duration: 0.6,
      ease: "easeOut",
      onUpdate: (latestMax) => {
        v.max = latestMax;
        draw();
      },
    });
    draw();
  }, [rates]);

  useLayoutEffect(() => {
    return () => {
      shiftAnim.current?.stop();
      maxAnim.current?.stop();
    };
  }, []);

  if (rates.length < 2) {
    return (
      <div aria-hidden className="flex h-8 w-full items-end px-4 pb-1">
        <div className="h-px w-full bg-border/60" />
      </div>
    );
  }
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      preserveAspectRatio="none"
      className="pointer-events-none block h-8 w-full"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path ref={area} fill={`url(#${gradId})`} />
      <path
        ref={down}
        className="fill-none stroke-primary/65"
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
      />
      <path
        ref={up}
        className="fill-none stroke-chart-3/55"
        strokeWidth={1.1}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * Live status caption: status dot, uptime, and clickable node latency (or health problem).
 */
function LiveCaption({
  now,
  latency,
  onTest,
}: {
  now: number;
  latency: Latency | undefined;
  onTest: () => void;
}) {
  const { data: s } = useProxyStatus();
  if (!s) return null;
  const h = s.health;
  const failure = typeof latency === "object" ? latency : undefined;
  const problem = h
    ? !h.online
      ? t("proxy.hero.offline")
      : !h.node_ok
        ? t("proxy.hero.nodeDown")
        : null
    : null;
  const nodeBusy =
    s.routing !== "direct" && !s.blocked && h?.pool_saturated && !h.recovering;

  const dotClass = problem
    ? h?.online
      ? TONE.warnBg
      : "bg-destructive"
    : failure
      ? "bg-destructive"
      : nodeBusy
        ? TONE.warnBg
        : TONE.goodBg;

  const delay =
    latency === "pending" ? (
      <SweepShine>{t("proxy.node.testing")}</SweepShine>
    ) : typeof latency === "number" ? (
      <span className={latencyTone(latency)}>{latency} ms</span>
    ) : failure ? (
      <span className="text-destructive">{failure.label}</span>
    ) : h?.delay_ms != null ? (
      `${h.delay_ms} ms`
    ) : (
      t("proxy.hero.testRun")
    );

  return (
    <span
      className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
      title={h?.error}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
      />
      {problem && h ? (
        <span className={h.online ? TONE.warn : "text-destructive"}>
          {problem} {formatAge(now - h.since)}
        </span>
      ) : (
        <>
          {nodeBusy ? (
            <span className={TONE.warn}>{t("proxy.hero.nodeBusy")}</span>
          ) : s.since != null ? (
            <span>{clockDuration(now - s.since * 1000)}</span>
          ) : null}
          {(nodeBusy || s.since != null) && (
            <span aria-hidden="true">·</span>
          )}
          <button
            type="button"
            onClick={onTest}
            disabled={latency === "pending"}
            title={
              failure?.detail ??
              `${t("proxy.hero.test")} · ${t("proxy.hero.healthHint")}`
            }
            className="-mx-1 rounded px-1 outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {delay}
          </button>
        </>
      )}
    </span>
  );
}

/** 3-column live traffic panel (download, upload, session total) paired with its own sparkline. */
function LiveTraffic({
  down,
  up,
  total,
  rates,
  className,
}: {
  down: number;
  up: number;
  total: number;
  rates: Rate[];
  className?: string;
}) {
  const items = [
    {
      label: t("proxy.hero.down"),
      value: rateText(down),
      primary: true,
      dot: "bg-primary",
    },
    {
      label: t("proxy.hero.up"),
      value: rateText(up),
      primary: false,
      dot: "bg-chart-3",
    },
    {
      label: t("proxy.hero.sessionTraffic"),
      value: formatBytes(total),
      primary: false,
      dot: null,
    },
  ];
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between overflow-hidden bg-muted/15 tabular-nums",
        className,
      )}
    >
      <div className="grid grid-cols-3 gap-2 px-4 pt-3 pb-1.5">
        {items.map(({ label, value, primary, dot }) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-1.5 text-[11px] leading-tight text-muted-foreground">
              {dot && (
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 shrink-0 rounded-full", dot)}
                />
              )}
              <span className="truncate">{label}</span>
            </span>
            <span
              className={cn(
                "truncate text-sm font-semibold leading-tight whitespace-pre",
                primary && "text-primary",
              )}
            >
              {value}
            </span>
          </div>
        ))}
      </div>
      <Sparkline rates={rates} />
    </div>
  );
}

/**
 * PC version of One Node's proxy hero card:
 * 1. Header row: active node + live caption + switch on the left, routing mode & active config on the right.
 * 2. Running body: 2-column desktop split with Egress IP / IPWhere purity on the left and live traffic on the right.
 * 3. Footer row: bulk connectivity test across expanded node groups.
 */
export function ConnectHero({ profile }: { profile: Profile }) {
  const status = useProxyStatus();
  const s = status.data;
  const set = useSetProxy();
  const rates = useRates();
  const { probe, probeAll } = useProbe();
  const latencies = useAtomValue(latencyAtom);
  const folded = useAtomValue(foldedAtom);
  const egress = useEgress(profile, s);

  const nodes = allNodes(profile);
  const empty = nodes.length === 0;
  const selected = nodes.find((n) => n.id === profile.selected);
  const enabled = s?.enabled ?? profile.enabled;
  const state = s?.state ?? (profile.enabled ? "starting" : "off");
  const routing = s?.routing ?? profile.routing;
  const config =
    profile.configs.find(
      (c) => c.id === (s?.config ?? profile.active_config),
    ) ?? profile.configs[0];
  const busy = set.isPending;
  const running = state === "running";
  const direct = routing === "direct";
  const nodeId = s?.node?.id ?? selected?.id;
  const nodeName = (running && s?.node?.name) || selected?.name;
  const total = (s?.up ?? 0) + (s?.down ?? 0);
  const rate = rates.at(-1) ?? { up: 0, down: 0 };

  const expandedIds = [
    ...profile.subscriptions.flatMap((sub) =>
      folded[`sub:${sub.id}`]
        ? []
        : sub.nodes.filter((n) => !n.problem).map((n) => n.id),
    ),
    ...(folded.local
      ? []
      : profile.local_nodes.filter((n) => !n.problem).map((n) => n.id)),
  ];
  const results = expandedIds.map((id) => latencies[id]);
  const testing = results.some((r) => r === "pending");
  const done = results.filter((r) => r !== undefined && r !== "pending");
  const ms = done.filter((r): r is number => typeof r === "number");
  const fastest = ms.length ? Math.min(...ms) : undefined;
  const testExpanded = () =>
    !testing && expandedIds.length > 0 && void probeAll(expandedIds);

  const toggle = (on: boolean) => set.mutate({ enabled: on });
  const pickRouting = (r: Routing) =>
    r !== routing && set.mutate({ routing: r });

  let caption: ReactNode;
  if (busy) {
    caption = (
      <SweepShine>
        {enabled ? t("proxy.hero.stopping") : t("proxy.hero.starting")}
      </SweepShine>
    );
  } else if (state === "starting") {
    caption = <SweepShine>{t("proxy.hero.starting")}</SweepShine>;
  } else if (running) {
    caption = (
      <LiveCaption
        now={status.dataUpdatedAt}
        latency={nodeId ? latencies[nodeId] : undefined}
        onTest={() => {
          if (nodeId) void probe(nodeId);
        }}
      />
    );
  } else if (state === "error") {
    caption = (
      <span className="text-destructive">{t("proxy.state.error")}</span>
    );
  } else {
    caption = selected
      ? t("proxy.state.off")
      : empty
        ? t("proxy.hero.emptyHint")
        : t("proxy.hero.pickNode");
  }

  let tally: ReactNode;
  if (testing) {
    tally = (
      <SweepShine>
        {t("proxy.hero.testProgress", {
          done: done.length,
          total: expandedIds.length,
        })}
      </SweepShine>
    );
  } else if (!expandedIds.length) {
    tally = t("proxy.hero.testExpandHint");
  } else if (done.length === expandedIds.length) {
    tally = ms.length ? (
      <>
        {t("proxy.hero.testAvailable", {
          ok: ms.length,
          total: expandedIds.length,
        })}{" "}
        <span className={latencyTone(fastest!)}>{fastest} ms</span>
      </>
    ) : (
      <span className="text-destructive">
        {t("proxy.hero.testAllFailed", { total: expandedIds.length })}
      </span>
    );
  } else {
    tally = t("proxy.hero.testPending", { total: expandedIds.length });
  }

  return (
    <div className="flex flex-col gap-2">
      <Card className="gap-0 divide-y divide-border/70 overflow-hidden py-0">
        {/* Row 1: Unified header — node status on left, routing + config + master switch on right */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3">
          <div className="order-1 flex min-w-0 flex-1 items-center gap-3">
            {nodeName && !(running && direct) ? (
              <NodeFlag
                name={nodeName}
                country={
                  running
                    ? egress?.profile?.location?.country_code || undefined
                    : undefined
                }
                className="h-5 w-7 ring-1 ring-black/5 dark:ring-white/10"
              />
            ) : (
              <PlugIcon
                aria-hidden="true"
                className={cn(
                  "size-5 shrink-0 transition-colors",
                  running ? "text-primary" : "text-muted-foreground",
                )}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[15px] leading-tight font-semibold tracking-tight">
                {nodeName
                  ? plainName(nodeName)
                  : empty
                    ? t("proxy.state.off")
                    : t("proxy.hero.noNode")}
              </span>
              <span
                aria-live="polite"
                className="text-xs leading-tight text-muted-foreground tabular-nums"
              >
                {caption}
              </span>
            </div>
          </div>

          <div className="order-3 flex w-full items-center justify-between gap-2 md:order-2 md:w-auto md:justify-end">
            <AnimatedSegmentedTabs
              label={t("proxy.hero.routing")}
              value={routing}
              onValueChange={pickRouting}
              options={ROUTINGS.map((r) => ({
                value: r,
                label: routingLabel(r),
                tooltip: routingHint(r),
                disabled: busy,
              }))}
              listClassName="h-7.5"
              triggerClassName="px-2.5 py-0.5 text-xs"
            />
            {routing === "rule" && config?.name && (
              <Link
                to="/proxy/rules"
                title={t("proxy.hero.config")}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-muted/60 px-2 py-1 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <span className="max-w-28 truncate">{config.name}</span>
                <ChevronRightIcon className="size-3.5 shrink-0 opacity-70" />
              </Link>
            )}
          </div>

          <div className="order-2 flex shrink-0 items-center gap-3 md:order-3">
            <span
              aria-hidden="true"
              className="hidden h-5 w-px bg-border/80 md:block"
            />
            <Switch
              aria-label={
                enabled ? t("proxy.hero.turnOff") : t("proxy.hero.turnOn")
              }
              checked={busy ? !enabled : enabled}
              disabled={busy || (!enabled && !selected)}
              onCheckedChange={toggle}
            />
          </div>
        </div>

        {/* Row 2 (running): 2-column split — Egress IP & purity | Live traffic & sparkline */}
        {running && (
          <div
            className={cn(
              "grid divide-y divide-border/70",
              egress &&
                "md:grid-cols-[minmax(0,1.35fr)_minmax(18rem,1fr)] md:divide-x md:divide-y-0",
            )}
          >
            {egress && <EgressDetails checks={egress} />}
            <LiveTraffic
              down={rate.down}
              up={rate.up}
              total={total}
              rates={rates}
            />
          </div>
        )}

        {/* Row 3: Bulk connectivity test footer */}
        {!empty && (
          <button
            type="button"
            disabled={!expandedIds.length || testing}
            onClick={testExpanded}
            className={cn(
              "flex w-full items-center gap-2 bg-muted/20 px-4 py-2 text-left text-xs transition-colors outline-none focus-visible:bg-accent/60",
              expandedIds.length && !testing
                ? "hover:bg-accent/50 active:bg-accent/80"
                : "cursor-default",
            )}
          >
            <GaugeIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 transition-colors",
                testing ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="shrink-0 font-medium">{t("proxy.hero.test")}</span>
            <span
              aria-live="polite"
              className="min-w-0 flex-1 truncate text-muted-foreground tabular-nums"
            >
              {tally}
            </span>
            <span
              className={cn(
                "shrink-0 font-medium text-primary",
                (!expandedIds.length || testing) && "opacity-50",
              )}
            >
              {testing
                ? t("proxy.hero.testActionBusy")
                : t("proxy.hero.testAction")}
            </span>
          </button>
        )}
      </Card>

      {state === "error" && s?.error && (
        <Alert variant="destructive">
          <AlertTitle>{t("proxy.hero.errorTitle")}</AlertTitle>
          <AlertDescription>{s.error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
