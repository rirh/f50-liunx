import { cn } from "@/lib/utils";

interface F50HardwareVisualProps {
  /** Cellular link status drives the NETWORK LED indicator. */
  cellularState: "connected" | "connecting" | "down";
  /** Wi-Fi AP/client state drives the WIFI LED indicator. */
  wifiOn: boolean;
  /** Thermal alarm pulses the NETWORK indicator red. */
  hot?: boolean;
  className?: string;
}

/**
 * Official ZTE F50 5G+ hardware photo with live glowing LED overlays
 * aligned directly to the physical NETWORK and WIFI indicator dots.
 */
export function F50HardwareVisual({
  cellularState,
  wifiOn,
  hot,
  className,
}: F50HardwareVisualProps) {
  const networkLed = hot
    ? "bg-red-500 shadow-[0_0_6px_2px_rgba(239,68,68,0.85)] animate-pulse"
    : cellularState === "connected"
      ? "bg-emerald-400 shadow-[0_0_5px_1.5px_rgba(52,211,153,0.8)]"
      : cellularState === "connecting"
        ? "bg-amber-400 shadow-[0_0_5px_1.5px_rgba(251,191,36,0.8)] animate-pulse"
        : "bg-slate-400/70";

  const wifiLed = wifiOn
    ? "bg-sky-400 shadow-[0_0_5px_1.5px_rgba(56,189,248,0.8)]"
    : "bg-slate-400/50";

  return (
    <div
      className={cn(
        "relative mx-auto flex w-[132px] items-center justify-center select-none",
        className,
      )}
    >
      <img
        src="/f50-device.png"
        alt="ZTE F50 5G+"
        width={480}
        height={384}
        draggable={false}
        className="block h-auto w-full object-contain drop-shadow-[0_8px_16px_rgba(15,23,42,0.12)] dark:drop-shadow-[0_10px_20px_rgba(0,0,0,0.5)]"
      />
      {/* NETWORK LED */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-[13.8%] left-[70.4%] size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors",
          networkLed,
        )}
      />
      {/* WIFI LED */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-[13.8%] left-[85.6%] size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors",
          wifiLed,
        )}
      />
    </div>
  );
}
