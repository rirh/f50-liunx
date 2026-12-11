import type { LogScope } from "./types";

/** "Fri Nov 13 18:48:16 2026 kern.warn kernel: …": the time, the facility.level, then the message. */
export const SYSLOG_LINE = /^(\w{3} \w{3} +\d+ [\d:]{8} \d{4}) (\S+)\.(\w+) (.*)$/;

const ERROR_LEVELS = new Set(["emerg", "alert", "crit", "err", "warn"]);

/**
 * Harmless vendor-kernel messages on the battery-less ZTE F50 that drown out real errors in the
 * "errors" view (still shown in "all" and "kernel" views for low-level debugging):
 * - `charger-manager`: polls a missing battery thermistor every 15 s
 * - `sprd-wlan: reorder_replay_detection`: routine out-of-order AMPDU frames logged at kern.err
 * - `edma_pending_q_buffer: N callbacks suppressed`: vendor EDMA printk rate-limit notice
 * - `mdbg_ring_write`: Marlin3 firmware ARM log ring overflow (historical buffer lines)
 */
const KNOWN_KERNEL_NOISE: readonly RegExp[] = [
  /charger-manager: battery overheat or cold is still abnormal/,
  /sprd-wlan: reorder_replay_detection:/,
  /edma_pending_q_buffer: \d+ callbacks suppressed/,
  /mdbg_ring_write/,
];

function isKnownKernelNoise(facility: string, message: string): boolean {
  return (
    facility === "kern" && KNOWN_KERNEL_NOISE.some((re) => re.test(message))
  );
}

type Section = "none" | "dmesg" | "system";

export function filterLogLines(
  lines: string[],
  scope: LogScope,
  needle: string,
): string[] {
  if (scope === "all" && !needle) return lines;

  const out: string[] = [];
  let section: Section = "none";
  let pendingHeader: string | null = null;
  let lastScopeMatch = false;

  for (const line of lines) {
    if (line.startsWith("--- ")) {
      section = line.startsWith("--- dmesg") ? "dmesg" : "system";
      lastScopeMatch = false;
      pendingHeader =
        scope === "all" ||
        (scope === "kernel" && section === "dmesg") ||
        ((scope === "services" || scope === "errors") && section === "system")
          ? line
          : null;
      continue;
    }

    if (!line.trim()) continue;

    let inScope = false;
    if (scope === "all") {
      inScope = true;
    } else if (scope === "kernel") {
      inScope = section === "dmesg";
    } else if (section === "system") {
      const m = SYSLOG_LINE.exec(line);
      if (m) {
        const [, , facility, level, message] = m;
        lastScopeMatch =
          scope === "services"
            ? facility !== "kern"
            : ERROR_LEVELS.has(level) && !isKnownKernelNoise(facility, message);
      }
      inScope = lastScopeMatch;
    }

    if (!inScope) continue;
    if (needle && !line.toLowerCase().includes(needle)) continue;

    if (pendingHeader) {
      out.push(pendingHeader);
      pendingHeader = null;
    }
    out.push(line);
  }

  return out;
}
