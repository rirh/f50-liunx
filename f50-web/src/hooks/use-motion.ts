/**
 * Motion helpers for live figures: a number that eases to its new value, and cards that come in one after another.
 *
 * Both honour `prefers-reduced-motion`: the value is set at once and the cards simply appear. Animations belong to
 * the component (stopped on unmount), and nothing animates layout: only opacity, transforms and text.
 */
import { type RefObject, useLayoutEffect, useRef } from "react";
import { animate, stagger } from "motion/react";

/**
 * Apple's ease-out (the curve UIKit sheets settle on, `--ease-apple` in CSS): it leaves at once and spends its
 * second half settling, so things glide to rest instead of stopping. `APPLE_IN_OUT` is for size changes, which
 * should start gently too.
 */
export const APPLE_EASE = [0.32, 0.72, 0, 1] as const;
export const APPLE_IN_OUT = [0.65, 0, 0.35, 1] as const;

export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Eases the text of `ref` from the last value to `value` over `duration` seconds, writing `format(n)` on each
 * frame. `null` writes `format(null)` at once. Returns nothing: the element's text is the output.
 */
export function useTweenedText(
  ref: RefObject<HTMLElement | null>,
  value: number | null | undefined,
  format: (n: number | null) => string,
  duration = 0.8,
) {
  const shown = useRef<number | null>(null);
  const formatRef = useRef(format);

  useLayoutEffect(() => {
    formatRef.current = format;
  }, [format]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const target = value ?? null;
    const from = shown.current;
    if (target == null || from == null || prefersReducedMotion()) {
      shown.current = target;
      el.textContent = formatRef.current(target);
      return;
    }
    const controls = animate(from, target, {
      duration,
      ease: APPLE_EASE,
      onUpdate: (latest) => {
        shown.current = latest;
        el.textContent = formatRef.current(latest);
      },
    });
    return () => controls.stop();
  }, [duration, ref, value]);
}

/**
 * The direct children of `ref` that match `selector` rise in one after another, once: when `ready` first turns
 * true (the data arrived). Later updates never replay it.
 */
export function useStaggerIn(
  ref: RefObject<HTMLElement | null>,
  ready: boolean,
  selector = ":scope > *",
) {
  const done = useRef(false);
  useLayoutEffect(() => {
    if (!ready || done.current || !ref.current) return;
    if (prefersReducedMotion()) {
      done.current = true;
      return;
    }
    const nodes = Array.from(ref.current.querySelectorAll<HTMLElement>(selector));
    if (nodes.length === 0) return;
    done.current = true;
    let finished = false;
    const step = nodes.length > 1 ? 0.3 / (nodes.length - 1) : 0;
    const controls = animate(
      nodes,
      { opacity: [0, 1], y: [10, 0], scale: [0.985, 1] },
      { duration: 0.7, ease: APPLE_EASE, delay: stagger(step) },
    );
    void controls.then(() => {
      finished = true;
    });
    return () => {
      if (!finished) {
        controls.cancel();
        done.current = false;
      }
      for (const n of nodes) {
        n.style.opacity = "";
        n.style.transform = "";
      }
    };
  }, [ready, ref, selector]);
}
