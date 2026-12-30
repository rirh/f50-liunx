import { useState } from "react";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { CheckIcon, CopyIcon } from "lucide-react";

/**
 * A private figure shown masked in the middle (138****5678): the tag is the copy button
 * and copies the whole value, its small icon a tick once copied.
 */
export function CopyTag({
  label,
  value,
  shown,
}: {
  label: string;
  value: string;
  shown: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    copyText(value).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => toast.error(t("dashboard.device.copyFailed")),
    );
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <button
      type="button"
      className="group/tag inline-flex h-5 min-w-0 cursor-pointer items-center gap-1 overflow-hidden rounded-[5px] bg-foreground/[0.06] ps-1.5 pe-1 text-2xs leading-none tabular-nums transition-colors outline-none hover:bg-foreground/[0.1] focus-visible:ring-2 focus-visible:ring-ring/50"
      title={copied ? t("common.action.copied") : t("common.action.copy")}
      aria-label={`${label} ${shown}, ${t("common.action.copy")}`}
      onClick={() => void copy()}
    >
      <span className="shrink-0 font-semibold text-muted-foreground/80">
        {label}
      </span>
      <span className="truncate font-medium text-foreground/80">{shown}</span>
      <Icon
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          copied
            ? "text-[#248A3D] dark:text-[#30D158]"
            : "text-muted-foreground/70 group-hover/tag:text-foreground",
        )}
      />
    </button>
  );
}

/** Keeps `head` and `tail` characters and stars the rest: 867306062456515 -> 8673*******6515. */
export const maskMiddle = (v: string, head: number, tail: number) =>
  v.length <= head + tail
    ? v
    : v.slice(0, head) + "*".repeat(v.length - head - tail) + v.slice(-tail);

/** The own number as 138****5678; a +86 number keeps its country code apart (+86 138****5678). */
export const maskNumber = (n: string) => {
  const local = /^\+86(\d{11})$/.exec(n);
  return local ? `+86 ${maskMiddle(local[1], 3, 4)}` : maskMiddle(n, 3, 4);
};
