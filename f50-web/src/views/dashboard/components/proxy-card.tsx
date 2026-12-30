import { Link, useNavigate } from "react-router-dom";
import { SweepShine } from "@/components/ui/sweep-shine";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NodeFlag } from "@/views/proxy/components/node-flag";
import { routingLabel, ROUTING_ICON } from "@/views/proxy/lib/configs";
import { plainName } from "@/views/proxy/lib/country";
import {
  allNodes,
  clockDuration,
  latencyTone,
  rateText,
} from "@/views/proxy/lib/format";
import { useRates } from "@/views/proxy/lib/rates";
import { useEgress, useProfile, useSetProxy } from "@/views/proxy/queries";
import type { ProxyStatus } from "@/views/proxy/types";
import { ChevronRightIcon, LayersIcon, ShieldCheckIcon } from "lucide-react";
import { proxyIssue } from "../health";

const MAX_GROUPS = 4;

export function ProxyCard({
  status: s,
  at,
}: {
  status?: ProxyStatus;
  at: number;
}) {
  const navigate = useNavigate();
  const { data: profile } = useProfile();
  const egress = useEgress(profile, s);
  const set = useSetProxy();
  const rate = useRates().at(-1);
  if (!s && !profile) return null;

  const exit = egress?.profile;
  const purity = exit?.purity != null ? Math.round(exit.purity) : null;
  const exitSummary = exit
    ? [
        exit.ip,
        [exit.location?.country, exit.location?.city].filter(Boolean).join(" "),
        exit.network?.isp || exit.network?.organization,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const selected = profile
    ? allNodes(profile).find((n) => n.id === profile.selected)
    : undefined;
  const enabled = s?.enabled ?? profile?.enabled ?? false;
  const routing = s?.routing ?? profile?.routing ?? "rule";
  const running = s?.state === "running";
  const RoutingIcon = ROUTING_ICON[routing];
  const issue = proxyIssue(s);
  const delay =
    running && routing !== "direct" && !issue ? s.health?.delay_ms : null;

  const rawNodeName = s?.node?.name || selected?.name || "";
  const nodeName = rawNodeName ? plainName(rawNodeName) : t("proxy.hero.noNode");

  const caption = !s
    ? t("dashboard.network.proxyUnavailable")
    : issue?.text ??
      (running && s.since
        ? t("dashboard.proxy.runningFor", {
            time: clockDuration(at - s.since * 1000),
          })
        : t(`proxy.state.${s.state}`));

  const groups = s?.groups ?? [];
  const visibleGroups = groups.slice(0, MAX_GROUPS);
  const extraGroups = groups.length - visibleGroups.length;

  return (
    <section
      role="link"
      tabIndex={0}
      onClick={() => navigate("/proxy")}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          navigate("/proxy");
        }
      }}
      className="group/proxy flex cursor-pointer flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground transition-[box-shadow,background-color] hover:ring-1 hover:ring-border focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* Top Row: Flag + Node Name + Routing Mode + Live Status + Switch */}
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="relative shrink-0">
            <NodeFlag
              name={rawNodeName}
              country={exit?.location?.country_code}
              className="h-7 w-10 rounded-[6px]"
            />
            <span
              aria-hidden
              className={cn(
                "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-card",
                running
                  ? issue?.bad
                    ? "bg-destructive"
                    : issue
                      ? "bg-amber-500"
                      : "bg-emerald-500"
                  : "bg-muted-foreground/40",
              )}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="truncate text-sm font-semibold group-hover/proxy:text-primary">
                {nodeName}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                <RoutingIcon className="size-3" />
                {routingLabel(routing)}
              </span>
              {purity != null && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium tabular-nums",
                        purity >= 80
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                          : purity >= 50
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                            : "bg-destructive/10 text-destructive",
                      )}
                    >
                      <ShieldCheckIcon className="size-3" aria-hidden />
                      {t("proxy.hero.egress.purity")} {purity}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs text-2xs tabular-nums">
                    <div>{t("proxy.hero.egress.purityTitle")}</div>
                    {exitSummary && (
                      <div className="mt-0.5 opacity-80">{exitSummary}</div>
                    )}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-2xs tabular-nums">
              <span
                aria-live="polite"
                title={s?.error ?? undefined}
                className={cn(
                  "text-muted-foreground",
                  issue?.bad
                    ? "text-destructive"
                    : issue && "text-amber-600 dark:text-amber-400",
                )}
              >
                {set.isPending ? (
                  <SweepShine>
                    {enabled ? t("proxy.hero.stopping") : t("proxy.hero.starting")}
                  </SweepShine>
                ) : (
                  caption
                )}
              </span>
              {delay != null && delay > 0 && (
                <span
                  className={cn("font-medium", latencyTone(delay))}
                  title={t("proxy.hero.healthHint")}
                >
                  · {delay} ms
                </span>
              )}
            </div>
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Switch
            aria-label={
              enabled ? t("proxy.hero.turnOff") : t("proxy.hero.turnOn")
            }
            checked={set.isPending ? !enabled : enabled}
            disabled={!s || set.isPending || (!enabled && !selected)}
            onCheckedChange={(on) => set.mutate({ enabled: on })}
          />
          <ChevronRightIcon
            aria-hidden
            className="size-4 text-muted-foreground/50 transition-transform group-hover/proxy:translate-x-0.5 group-hover/proxy:text-foreground"
          />
        </div>
      </header>

      {/* Policy Groups Strip (Strategies) */}
      {visibleGroups.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {visibleGroups.map((g) => (
            <Link
              key={g.name}
              to="/proxy/rules"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-muted/65 px-2 py-1 text-2xs transition-colors hover:bg-muted"
            >
              <LayersIcon className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate font-medium text-foreground/85">
                {g.name}
              </span>
              {g.selected && (
                <>
                  <span className="text-muted-foreground/60">→</span>
                  <NodeFlag
                    name={g.selected}
                    className="h-3 w-4.5 rounded-[2px]"
                  />
                  <span className="max-w-[96px] truncate text-muted-foreground">
                    {plainName(g.selected)}
                  </span>
                </>
              )}
            </Link>
          ))}
          {extraGroups > 0 && (
            <span className="rounded-lg bg-muted/50 px-2 py-1 text-2xs text-muted-foreground tabular-nums">
              +{extraGroups}
            </span>
          )}
        </div>
      )}

      {/* Compact Live Throughput & Session Traffic Footer */}
      {running && s && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/60 pt-2.5 text-xs tabular-nums">
          <div className="flex items-center gap-3">
            <span
              className="font-medium text-[#16A34A] dark:text-[#4ADE80]"
              title={t("dashboard.proxy.total", { size: formatBytes(s.down) })}
            >
              ↓ {rate ? rateText(rate.down) : "—"}
            </span>
            <span
              className="font-medium text-[#1677FF] dark:text-[#60A5FA]"
              title={t("dashboard.proxy.total", { size: formatBytes(s.up) })}
            >
              ↑ {rate ? rateText(rate.up) : "—"}
            </span>
          </div>
          <div className="flex items-center gap-2 text-2xs text-muted-foreground">
            <span>
              {t("dashboard.proxy.total", { size: formatBytes(s.up + s.down) })}
            </span>
            {s.config && <span>· {s.config}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
