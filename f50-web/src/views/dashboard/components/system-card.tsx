import { Link } from "react-router-dom";
import { AnimatedNumber } from "@/components/f50/animated-number";
import { FillMeter } from "@/components/f50/fill-meter";
import { t } from "@/i18n";
import { formatBytes, formatDuration } from "@/lib/format";
import { useSeries } from "@/lib/series";
import { tempShare, tempTone } from "@/lib/utils";
import { getIdentity } from "@/views/cellular/signal/api";
import { getInfo, systemKeys } from "@/views/system/overview/api";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRightIcon,
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  ThermometerIcon,
} from "lucide-react";
import { CopyTag, maskMiddle } from "./copy-tag";
import { F50HardwareVisual } from "./f50-hardware-visual";
import type { DashboardStatus } from "../types";

const ok = <T,>(p: { ok: true; data: T } | { ok: false } | undefined) =>
  p?.ok ? p.data : null;

const share = (
  used: number | null | undefined,
  total: number | null | undefined,
) => (used != null && total ? (used / total) * 100 : null);

const kb = (n: number | null | undefined) =>
  n == null ? "—" : formatBytes(n * 1024);

const pct = (digits: number) => (n: number | null) =>
  n == null ? "—" : `${n.toFixed(digits)}%`;

const celsius = (n: number | null | undefined) =>
  n == null ? "—" : `${n.toFixed(1)} °C`;

/** The modem's IMEI belongs to the F50 hardware card; click to copy the full value. */
function ImeiTag() {
  const q = useQuery({
    queryKey: ["modem", "identity"],
    queryFn: ({ signal }) => getIdentity(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const imei = q.data?.ident?.imei;
  if (!imei) return null;
  return <CopyTag label="IMEI" value={imei} shown={maskMiddle(imei, 4, 4)} />;
}

/** Real ZTE F50 5G+ studio photo with live NETWORK & WIFI LED indicators on a subtle surface pad. */
function DeviceMark({ s }: { s: DashboardStatus }) {
  const data = ok(s.data);
  const wifi = ok(s.wifi);
  const system = ok(s.system);
  return (
    <div className="flex shrink-0 items-center justify-center rounded-xl bg-muted/65 p-1.5">
      <F50HardwareVisual
        className="mx-0 w-[62px] shrink-0"
        cellularState={
          data?.state === "connected"
            ? "connected"
            : data?.state === "connecting"
              ? "connecting"
              : "down"
        }
        wifiOn={!!wifi?.enabled && !wifi.client_mode}
        hot={!!system?.heat_alarm}
      />
    </div>
  );
}

export function SystemCard({ s }: { s: DashboardStatus }) {
  const info = useQuery({
    queryKey: systemKeys.info,
    queryFn: getInfo,
    staleTime: 60_000,
  });
  const i = info.data;
  const system = ok(s.system);
  const cpu = useSeries("system").at(-1)?.cpu ?? null;

  const mem = system?.memory ?? i?.memory;
  const memUsed =
    mem?.total_kb != null && mem.avail_kb != null
      ? mem.total_kb - mem.avail_kb
      : null;
  const memShare = share(memUsed, mem?.total_kb);
  const disk = i?.storage?.disk ?? i?.storage?.root ?? null;
  const diskShare = share(disk?.used_kb, disk?.size_kb);
  const temps = system?.temperatures;
  const hottest = temps ? (temps.hottest ?? temps.cpu) : null;
  const hot = !!system?.heat_alarm;
  const uptime = system?.uptime ?? i?.uptime ?? null;

  return (
    <article className="@container flex flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground">
      <div className="flex min-w-0 items-center gap-3">
        <DeviceMark s={s} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Link
            to="/system/overview"
            className="group flex min-w-0 items-baseline gap-1.5"
          >
            <span className="truncate text-sm font-semibold group-hover:text-primary">
              {i?.hostname ?? "ZTE F50"}
            </span>
            {i?.model && (
              <span className="truncate text-xs text-muted-foreground">
                {i.model}
              </span>
            )}
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs whitespace-nowrap text-muted-foreground">
            <span className="shrink-0">
              {uptime == null
                ? "—"
                : t("dashboard.overview.uptime", {
                    time: formatDuration(uptime),
                  })}
            </span>
            {hot && (
              <span className="shrink-0 font-medium text-destructive">
                · {t("dashboard.hero.hot")}
              </span>
            )}
            <ImeiTag />
          </div>
        </div>
        <Link
          to="/system/overview"
          aria-label={t("dashboard.hero.system")}
          className="group -me-1 p-1"
        >
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5"
          />
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4 [&>div]:px-2 [&>div>div:first-child]:flex-wrap [&>div>div:first-child]:gap-1">
        <FillMeter
          icon={CpuIcon}
          label={t("dashboard.hero.cpu")}
          value={<AnimatedNumber value={cpu} format={pct(1)} />}
          percent={cpu}
          hint={
            system?.cpu_throttling
              ? t("dashboard.hero.cpuThrottling")
              : system?.load
                ? t("dashboard.device.cores", { n: system.load.n })
                : undefined
          }
        />
        <FillMeter
          icon={MemoryStickIcon}
          label={t("dashboard.hero.memory")}
          value={<AnimatedNumber value={memShare} format={pct(0)} />}
          percent={memShare}
          hint={`${kb(memUsed)} / ${kb(mem?.total_kb)}`}
        />
        <FillMeter
          icon={HardDriveIcon}
          label={t("dashboard.device.storage")}
          value={pct(0)(diskShare)}
          percent={diskShare}
          hint={disk ? `${kb(disk.used_kb)} / ${kb(disk.size_kb)}` : undefined}
        />
        <FillMeter
          icon={ThermometerIcon}
          label={t("system.overview.live.hottest")}
          value={<AnimatedNumber value={hottest} format={celsius} />}
          percent={hot ? 100 : tempShare(hottest)}
          tone={hot ? "danger" : tempTone(hottest)}
          hint={temps ? `SoC ${celsius(temps.soc)}` : undefined}
        />
      </div>
    </article>
  );
}
