import { type ReactNode, useLayoutEffect, useRef } from "react";
import { APPLE_EASE, prefersReducedMotion } from "@/hooks/use-motion";
import { animate } from "motion/react";

/** The page's scroll area; a new route fades and rises in on Apple's ease. */
export function PageTransition({
  children,
  routeKey,
}: {
  children: ReactNode;
  routeKey: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      el.style.opacity = "1";
      el.style.transform = "";
      return;
    }
    const controls = animate(
      el,
      { opacity: [0, 1], y: [10, 0] },
      { duration: 0.45, ease: APPLE_EASE },
    );
    return () => {
      controls.stop();
      el.style.opacity = "";
      el.style.transform = "";
    };
  }, [routeKey]);
  return (
    <div
      ref={ref}
      className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
    >
      {children}
    </div>
  );
}
