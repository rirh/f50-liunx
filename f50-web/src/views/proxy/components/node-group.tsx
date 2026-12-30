import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  APPLE_EASE,
  APPLE_IN_OUT,
  prefersReducedMotion,
} from "@/hooks/use-motion";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { ChevronRightIcon } from "lucide-react";
import { animate, stagger } from "motion/react";

/**
 * A foldable card of rows (a subscription's nodes, the local nodes, a 策略组): the header is a title and one plain
 * line, its icon actions, then the disclosure chevron; folding leaves the header.
 *
 * The body stays mounted and GSAP folds it: the height eases in and out on Apple's curve, and on opening (and on
 * the first showing) the `[data-tile]` children rise in one after another. Closed, it is inert.
 */
export function NodeGroup({
  title,
  description,
  open,
  onOpenChange,
  actions,
  contentClassName,
  bare,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions?: ReactNode;
  contentClassName?: string;
  /** On a wide screen, no card: the header is a plain line on the page and the content sits right under it. */
  bare?: boolean;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  // the last state drawn: a run with the same `open` (the first, or StrictMode's second) sets it without a fold
  const drawn = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const first = drawn.current === null || drawn.current === open;
    drawn.current = open;
    const still = prefersReducedMotion();
    const stops: Array<{ stop: () => void }> = [];

    if (!open) {
      if (first || still) {
        el.style.height = "0px";
        el.style.opacity = "0";
        el.style.visibility = "hidden";
      } else {
        const ctrl = animate(
          el,
          { height: [el.offsetHeight, 0], opacity: [1, 0] },
          {
            duration: 0.42,
            ease: APPLE_IN_OUT,
            onComplete: () => {
              el.style.visibility = "hidden";
            },
          },
        );
        stops.push(ctrl);
      }
      return () => stops.forEach((c) => c.stop());
    }

    el.style.visibility = "";
    if (still) {
      el.style.height = "";
      el.style.opacity = "";
      return;
    }

    if (!first) {
      const startHeight = el.offsetHeight;
      el.style.height = "auto";
      const targetHeight = el.offsetHeight;
      el.style.height = `${startHeight}px`;
      const ctrl = animate(
        el,
        { height: [startHeight, targetHeight], opacity: [0, 1] },
        {
          duration: 0.5,
          ease: APPLE_IN_OUT,
          onComplete: () => {
            el.style.height = "";
            el.style.opacity = "";
          },
        },
      );
      stops.push(ctrl);
    } else {
      el.style.height = "";
      el.style.opacity = "";
    }

    const tiles = Array.from(el.querySelectorAll<HTMLElement>("[data-tile]"));
    if (tiles.length > 0) {
      const step = tiles.length > 1 ? 0.24 / (tiles.length - 1) : 0;
      const tileCtrl = animate(
        tiles,
        { opacity: [0, 1], y: [8, 0], scale: [0.985, 1] },
        {
          duration: 0.6,
          ease: APPLE_EASE,
          delay: stagger(step, { startDelay: first ? 0 : 0.06 }),
        },
      );
      stops.push(tileCtrl);
    }

    return () => stops.forEach((c) => c.stop());
  }, [open]);
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} asChild>
      <Card
        size="sm"
        className={cn(
          "gap-0 py-0",
          bare &&
            "rounded-[18px] md:overflow-visible md:rounded-none md:bg-transparent md:shadow-none md:ring-0",
        )}
      >
        <div
          className={cn(
            "flex min-h-11 items-center gap-1 pr-2",
            bare && "md:min-h-8 md:px-0.5 md:pr-0 md:pb-2",
          )}
        >
          <CollapsibleTrigger
            className={cn(
              "flex min-w-0 flex-1 flex-col justify-center self-stretch py-2 pl-3.5 text-left outline-none focus-visible:bg-muted/60",
              bare &&
                "md:flex-row md:items-baseline md:justify-start md:gap-2.5 md:rounded-md md:py-1 md:pl-0",
            )}
          >
            <span
              className={cn(
                "truncate text-[13px] font-semibold",
                bare && "md:shrink-0 md:text-sm",
              )}
            >
              {title}
            </span>
            {description && (
              <span
                className={cn(
                  "truncate text-[11px] text-muted-foreground tabular-nums",
                  bare && "md:min-w-0 md:text-xs",
                )}
              >
                {description}
              </span>
            )}
          </CollapsibleTrigger>
          {actions}
          <CollapsibleTrigger
            aria-label={open ? t("proxy.fold.close") : t("proxy.fold.open")}
            className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent
          ref={body}
          forceMount
          inert={!open}
          className={cn(
            "overflow-hidden border-t border-border/70",
            bare && "md:border-t-0",
            contentClassName,
          )}
        >
          {children}
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
