import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SweepShine } from "@/components/ui/sweep-shine";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { CopyIcon, RefreshCwIcon } from "lucide-react";
import type { EgressChecks } from "../queries";
import type { EgressProfile } from "../types";

const NETWORK_LABEL = {
  residential: () => t("proxy.hero.egress.residential"),
  datacenter: () => t("proxy.hero.egress.datacenter"),
  public: () => t("proxy.hero.egress.public"),
  education: () => t("proxy.hero.egress.education"),
  unknown: () => "",
} as const;

function ExitTags({ profile }: { profile: EgressProfile }) {
  const [expanded, setExpanded] = useState(false);
  const { location, network, flags } = profile;
  const code = location?.country_code?.toUpperCase();
  const tags: { label: string; tone?: string }[] = [];

  if (code) {
    tags.push({
      label:
        code === "CN"
          ? t("proxy.hero.egress.domestic")
          : t("proxy.hero.egress.foreign"),
      tone: "bg-primary/10 text-primary",
    });
  }
  const type = network?.type;
  if (type && NETWORK_LABEL[type]) {
    const label = NETWORK_LABEL[type]();
    if (label) {
      tags.push({
        label,
        tone:
          type === "datacenter"
            ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
            : type === "residential"
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : undefined,
      });
    }
  }
  for (const label of new Set([
    location?.region,
    location?.city,
    location?.country,
    network?.isp || network?.organization,
  ])) {
    if (label) tags.push({ label });
  }
  if (network?.native != null) {
    tags.push({
      label: network.native
        ? t("proxy.hero.egress.native")
        : t("proxy.hero.egress.broadcast"),
    });
  }
  const flagLabels = [
    ["vpn", t("proxy.hero.egress.flagVpn")],
    ["proxy", t("proxy.hero.egress.flagProxy")],
    ["tor", t("proxy.hero.egress.flagTor")],
    ["abuse", t("proxy.hero.egress.flagAbuse")],
  ] as const;
  for (const [key, label] of flagLabels) {
    if (flags?.[key]) {
      tags.push({ label, tone: "bg-destructive/10 text-destructive" });
    }
  }
  if (!tags.length) return null;

  return (
    <div
      className={cn(
        "flex min-w-0 gap-1.5 text-[11px] leading-tight",
        expanded && "flex-wrap",
      )}
    >
      {(expanded ? tags : tags.slice(0, 5)).map(({ label, tone }, index) => (
        <span
          key={`${label}-${index}`}
          title={label}
          className={cn(
            "rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground",
            tone,
            expanded ? "max-w-full break-words" : "truncate",
            !expanded && index < 2 && "shrink-0",
          )}
        >
          {label}
        </span>
      ))}
      {tags.length > 5 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? t("proxy.hero.egress.collapseAria")
              : t("proxy.hero.egress.expandAria")
          }
          onClick={() => setExpanded(!expanded)}
          className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary hover:bg-primary/15"
        >
          {expanded ? t("proxy.hero.egress.collapse") : `+${tags.length - 5}`}
        </button>
      )}
    </div>
  );
}

const BANDS = [
  [0, "proxy.hero.egress.bandRiskHigh", "#e63030"],
  [30, "proxy.hero.egress.bandRisk", "#f57317"],
  [50, "proxy.hero.egress.bandFair", "#c88908"],
  [70, "proxy.hero.egress.bandClean", "#29ad59"],
  [85, "proxy.hero.egress.bandPure", "#178a40"],
] as const;

function Purity({ purity }: { purity: EgressProfile["purity"] }) {
  const score =
    purity != null && Number.isInteger(purity) && purity >= 0 && purity <= 100
      ? purity
      : null;
  let band: (typeof BANDS)[number] = BANDS[0];
  if (score != null) {
    for (const b of BANDS) {
      if (score >= b[0]) band = b;
    }
  }
  const [, labelKey, color] = band;

  return (
    <div
      className="flex items-center gap-2 text-[11px] text-muted-foreground"
      title={t("proxy.hero.egress.purityTitle")}
    >
      <span className="shrink-0">{t("proxy.hero.egress.purity")}</span>
      {score == null ? (
        <span>{t("proxy.hero.egress.noData")}</span>
      ) : (
        <>
          <div className="relative h-1.5 min-w-0 flex-1">
            <div className="flex h-full overflow-hidden rounded-full">
              {BANDS.map(([start, , backgroundColor], i) => (
                <span
                  key={start}
                  style={{
                    flex: (BANDS[i + 1]?.[0] ?? 100) - start,
                    backgroundColor,
                  }}
                />
              ))}
            </div>
            <span
              aria-hidden
              className="absolute top-1/2 block size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-card shadow-xs"
              style={{ left: `${score}%`, backgroundColor: color }}
            />
          </div>
          <span
            className="shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10px] leading-none font-semibold whitespace-nowrap text-white tabular-nums"
            style={{ backgroundColor: color }}
          >
            {score} {t(labelKey)}
          </span>
        </>
      )}
    </div>
  );
}

/** Live exit IP, ASN, location/network tags, and IPWhere purity scale (matching One Node). */
export function EgressDetails({
  checks,
  className,
}: {
  checks: EgressChecks;
  className?: string;
}) {
  const { profile, fetching, refresh } = checks;
  const ip = profile?.ip;
  const asn = profile?.network?.asn;

  const copyIp = async () => {
    if (!ip) return;
    try {
      await copyText(ip);
      toast.success(t("proxy.hero.egress.copied"));
    } catch {
      toast.error(t("proxy.hero.egress.copyFailed"));
    }
  };

  return (
    <section
      aria-label={t("proxy.hero.egress.section")}
      className={cn(
        "flex min-w-0 flex-col justify-center gap-2 px-4 py-3",
        className,
      )}
    >
      <div className="flex min-h-5 items-center gap-1.5">
        {ip ? (
          <>
            <span
              title={ip}
              className="select-all truncate font-mono text-[13px] font-semibold tracking-tight"
            >
              {ip}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              title={t("proxy.hero.egress.copy")}
              aria-label={t("proxy.hero.egress.copy")}
              className="size-5 text-primary"
              onClick={() => void copyIp()}
            >
              <CopyIcon className="size-3" />
            </Button>
          </>
        ) : fetching ? (
          <SweepShine className="text-xs">
            {t("proxy.hero.egress.checking")}
          </SweepShine>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("proxy.hero.egress.unavailable")}
          </span>
        )}
        <span className="flex-1" />
        {asn != null && asn > 0 && (
          <span
            title={profile?.network?.organization}
            className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-primary tabular-nums"
          >
            AS{asn}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={fetching}
          title={t("proxy.hero.egress.refresh")}
          aria-label={t("proxy.hero.egress.refresh")}
          onClick={refresh}
          className="size-5 text-primary"
        >
          <RefreshCwIcon
            className={cn("size-3", fetching && "motion-safe:animate-spin")}
          />
        </Button>
      </div>
      {profile ? (
        <>
          <ExitTags key={ip} profile={profile} />
          <Purity purity={profile.purity} />
        </>
      ) : (
        fetching && (
          <div
            aria-hidden
            className="h-9 space-y-2 pt-0.5 motion-safe:animate-pulse"
          >
            <div className="h-3.5 w-4/5 rounded bg-muted" />
            <div className="h-1.5 w-full rounded bg-muted" />
          </div>
        )
      )}
    </section>
  );
}
