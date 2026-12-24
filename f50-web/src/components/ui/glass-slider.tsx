"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "motion/react";
import { drawTrack } from "@/components/liquid-glass/controls/glass/draw";
import {
  PRESS,
  pressedLens,
  saturate,
  stepSpring,
  type Spring,
} from "@/components/liquid-glass/controls/glass/physics";
import { useGlassCanvas } from "@/components/liquid-glass/controls/glass/useGlassCanvas";
import { createTickFeedback } from "@/lib/sounds";
import { cn } from "@/lib/utils";

const TRACK = 32;
const REST = { w: 132, h: 68 };
const LENS = { w: 245, h: 120 };
const PRESS_LEAD = 22;
const MARGIN = { x: 80, top: 80, bottom: 220 };
const UNIT = 12 / TRACK;
const AREA_HEIGHT = REST.h * UNIT + 8;
const THUMBLESS_AREA_HEIGHT = 28;
const RUBBER_SPRING = { type: "spring", stiffness: 420, damping: 28, mass: 0.65 } as const;
const BAR_SPRING = { type: "spring", stiffness: 440, damping: 30, mass: 0.7 } as const;

type Drag = {
  id: number;
  x: number;
  start: number;
  before: number;
  moved: boolean;
  latest: number;
};

export type GlassSliderProps = Omit<
  ComponentProps<"input">,
  "children" | "type" | "value" | "defaultValue" | "min" | "max" | "step" | "onChange"
> & {
  value: number;
  min?: number;
  max?: number;
  step?: number | "any";
  label?: string;
  startIcon?: ReactNode;
  endIcon?: ReactNode;
  variant?: "default" | "thumbless";
  continuous?: boolean;
  onValueChange: (value: number) => void;
};

function rubberBand(overshoot: number) {
  if (overshoot === 0) return 0;
  return Math.sign(overshoot) * (1 - Math.exp(-Math.abs(overshoot) * 2.2));
}

function quantize(rawFraction: number, min: number, max: number, step: number | "any") {
  const raw = min + saturate(rawFraction) * (max - min);
  const stepped =
    step !== "any" && step > 0 ? min + Math.round((raw - min) / step) * step : raw;
  return Math.min(max, Math.max(min, stepped));
}

function useSliderTrack(
  value: number, min: number, max: number, step: number | "any",
  continuous: boolean, onValueChange: (next: number) => void, dir: string | undefined, reduced: boolean,
) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [{ width, rtl }, setTrackSize] = useState({ width: 0, rtl: false });
  const [tick] = useState(() => createTickFeedback());
  const [draftValue, setDraftValue] = useState<number | null>(null);
  const [overshoot, setOvershoot] = useState(0);

  const displayValue = draftValue ?? value;
  const fraction = max > min ? saturate((displayValue - min) / (max - min)) : 0;

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      setTrackSize({
        width: track.clientWidth,
        rtl: getComputedStyle(track).direction === "rtl",
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [dir]);

  function localFraction(event: PointerEvent<HTMLInputElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return 0;
    return rtl
      ? (rect.right - event.clientX) / rect.width
      : (event.clientX - rect.left) / rect.width;
  }

  function updateFromFraction(nextRaw: number) {
    const nextValue = quantize(nextRaw, min, max, step);
    const ratio = max > min ? saturate((nextValue - min) / (max - min)) : 0;
    if (nextValue !== displayValue) tick(step === "any" ? Math.round(ratio * 48) : nextValue, 0.85 + ratio * 0.55);
    if (dragRef.current) dragRef.current.latest = nextValue;
    if (continuous) {
      onValueChange(nextValue);
    } else {
      setDraftValue(nextValue);
    }
  }

  function release(event: PointerEvent<HTMLInputElement>, cancelled = false) {
    const drag = dragRef.current;
    if (drag?.id !== event.pointerId) return;
    if (cancelled) {
      if (continuous && !drag.moved) onValueChange(drag.before);
    } else if (!continuous) {
      onValueChange(drag.latest);
    }
    dragRef.current = null;
    setDraftValue(null);
    setOvershoot(0);
    return true;
  }

  const damped = reduced ? 0 : rubberBand(overshoot);
  const rubberX = damped * 6 * (rtl ? -1 : 1);
  const rubberScaleX = 1 + Math.abs(damped) * 0.035;
  const rubberScaleY = 1 - Math.abs(damped) * 0.06;
  return {
    trackRef, dragRef, width, rtl, displayValue, fraction, overshoot, setOvershoot,
    rubberX, rubberScaleX, rubberScaleY, localFraction, updateFromFraction, finish: release,
  };
}

export function GlassSlider(props: GlassSliderProps) {
  if (props.variant === "thumbless") {
    return <ThumblessGlassSlider {...props} />;
  }
  return <DefaultGlassSlider {...props} />;
}

function DefaultGlassSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  label,
  startIcon,
  endIcon,
  variant = "default",
  continuous = true,
  onValueChange,
  disabled,
  id,
  dir,
  className,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  ...props
}: GlassSliderProps) {
  const inputId = useId();
  const reduced = useReducedMotion() ?? false;
  const {
    trackRef, dragRef, width, rtl, displayValue, fraction, overshoot, setOvershoot,
    rubberX, rubberScaleX, rubberScaleY, localFraction, updateFromFraction, finish,
  } = useSliderTrack(value, min, max, step, continuous, onValueChange, dir, reduced);
  const thumbInset = Math.min(width / 2, (REST.w * UNIT) / 2);
  const thumbPosition = Math.max(
    thumbInset,
    Math.min(width - thumbInset, fraction * width),
  );
  const length = Math.max(width / UNIT, 1);
  const glassMotion = useRef({
    value: { x: fraction, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    stretch: 0,
    pressed: false,
  });
  function glassCenter() {
    const state = glassMotion.current;
    const lens = pressedLens(state.press.x, REST, LENS, 1);
    const press = saturate(state.press.x);
    const inset = Math.min(length / 2, lens.hx * (1 - 0.44 * press));
    const x = Math.min(
      length - inset,
      Math.max(inset, state.value.x * length - PRESS_LEAD * press),
    );
    return { lens, x };
  }

  const { canvasRef, invalidate, ready } = useGlassCanvas({
    width: width + MARGIN.x * 2 * UNIT,
    height: (MARGIN.top + MARGIN.bottom) * UNIT,
    unit: UNIT,
    cursorLight: true,
    step(dt, reducedMotion) {
      const state = glassMotion.current;
      const pressTarget = state.pressed && !disabled ? 1 : 0;
      if (reducedMotion) {
        state.value = { x: fraction, v: 0 };
        state.press = { x: pressTarget, v: 0 };
        state.stretch = 0;
        return false;
      }
      const moving = stepSpring(state.value, fraction, 30, 1, dt);
      const speed = state.value.v * length;
      const stretch = Math.max(-0.04, Math.min(0.04, speed * 9e-5));
      state.stretch += (stretch - state.stretch) * Math.min(1, dt * 18);
      const pressing = stepSpring(state.press, pressTarget, PRESS.omega, PRESS.zeta, dt);
      return moving || pressing || Math.abs(state.stretch) > 1e-4;
    },
    draw(bg, _fg, tokens) {
      const state = glassMotion.current;
      bg.save();
      if (rtl) {
        bg.translate(width + MARGIN.x * 2 * UNIT, 0);
        bg.scale(-1, 1);
      }
      drawTrack(bg, {
        x: MARGIN.x * UNIT,
        y: MARGIN.top * UNIT,
        length: width,
        height: TRACK * UNIT,
        fillEnd: (MARGIN.x + state.value.x * length) * UNIT,
        track: tokens.track,
        accent: tokens.accent,
      });
      bg.restore();
      const { lens, x } = glassCenter();
      return {
        ...lens,
        x: MARGIN.x + (rtl ? length - x : x),
        y: MARGIN.top,
        stretchX: 1 + Math.abs(state.stretch),
        stretchY: 1 - Math.abs(state.stretch) * 0.45,
        shiftX: state.stretch * (rtl ? 60 : -60),
        frostCenter: "#ffffff",
        frostEdge: "#e9ebef",
      };
    },
  });

  function release(event: PointerEvent<HTMLInputElement>, cancelled = false) {
    if (!finish(event, cancelled)) return;
    glassMotion.current.pressed = false;
    invalidate();
  }

  return (
    <div
      data-slot="glass-slider"
      data-variant={variant}
      dir={dir}
      className={cn("flex w-full max-w-md flex-col gap-2", disabled && "opacity-50", className)}
    >
      {label && (
        <div className="flex items-center justify-between px-1 text-[13px] font-medium">
          <label htmlFor={id ?? inputId} className="text-neutral-900 dark:text-white">
            {label}
          </label>
          <output className="text-neutral-500 tabular-nums">{Math.round(displayValue)}</output>
        </div>
      )}
      <div className="flex items-center gap-4 text-neutral-500">
        {startIcon && <span aria-hidden className="relative z-10 flex shrink-0">{startIcon}</span>}
        <div
          ref={trackRef}
          className="relative min-w-0 flex-1 touch-pan-y rounded-full select-none"
          style={{ height: AREA_HEIGHT }}
        >
          <motion.div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            animate={
              reduced
                ? { x: 0, scaleX: 1, scaleY: 1 }
                : { x: rubberX, scaleX: rubberScaleX, scaleY: rubberScaleY }
            }
            transition={
              reduced ? { duration: 0 } : overshoot !== 0 ? { duration: 0.04 } : RUBBER_SPRING
            }
          >
            <canvas
              ref={canvasRef}
              aria-hidden
              className="pointer-events-none absolute forced-colors:hidden"
              style={{
                left: -MARGIN.x * UNIT,
                top: AREA_HEIGHT / 2 - MARGIN.top * UNIT,
                width: width + MARGIN.x * 2 * UNIT,
                height: (MARGIN.top + MARGIN.bottom) * UNIT,
              }}
            />
          </motion.div>
          <input
            {...props}
            id={id ?? inputId}
            type="range"
            min={min}
            max={max}
            step={step}
            value={displayValue}
            disabled={disabled}
            data-slot="glass-slider-input"
            onChange={(event) => onValueChange(event.currentTarget.valueAsNumber)}
            onPointerDown={(event) => {
              onPointerDown?.(event);
              if (
                event.defaultPrevented || disabled || !ready || !width ||
                event.button !== 0 || dragRef.current ||
                window.matchMedia("(forced-colors: active)").matches
              ) return;

              const at = localFraction(event);
              const { lens, x } = glassCenter();
              const onThumb = Math.abs(at * length - x) <= lens.hx + 8;
              const startValue = onThumb ? value : quantize(at, min, max, step);
              dragRef.current = {
                id: event.pointerId,
                x: at,
                start: onThumb ? fraction : at,
                before: value,
                moved: false,
                latest: startValue,
              };
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
              glassMotion.current.pressed = true;
              if (!onThumb) updateFromFraction(at);
              invalidate();
            }}
            onPointerMove={(event) => {
              onPointerMove?.(event);
              const drag = dragRef.current;
              if (event.defaultPrevented || drag?.id !== event.pointerId) return;
              const delta = localFraction(event) - drag.x;
              if (Math.abs(delta) * width > 3) drag.moved = true;
              const raw = drag.start + delta;
              setOvershoot(raw < 0 ? raw : raw > 1 ? raw - 1 : 0);
              if (delta !== 0) updateFromFraction(raw);
            }}
            onPointerUp={(event) => {
              onPointerUp?.(event);
              release(event);
            }}
            onPointerCancel={(event) => {
              onPointerCancel?.(event);
              release(event, true);
            }}
            onLostPointerCapture={(event) => {
              onLostPointerCapture?.(event);
              release(event);
            }}
            className={cn(
              "peer absolute inset-0 z-10 m-0 size-full cursor-grab rounded-full accent-[#3291ff] outline-none active:cursor-grabbing disabled:cursor-not-allowed",
              ready && "opacity-0 forced-colors:opacity-100",
            )}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-0 z-20 hidden h-0.5 w-3 rounded-full bg-ring/70 ltr:-translate-x-1/2 rtl:translate-x-1/2 peer-[:focus-visible:not(:active)]:block forced-colors:bg-[Highlight] forced-colors:[forced-color-adjust:none]"
            style={{ insetInlineStart: thumbPosition }}
          />
        </div>
        {endIcon && <span aria-hidden className="relative z-10 flex shrink-0">{endIcon}</span>}
      </div>
    </div>
  );
}

function ThumblessGlassSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  label,
  startIcon,
  endIcon,
  continuous = true,
  onValueChange,
  disabled,
  id,
  dir,
  className,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  ...props
}: GlassSliderProps) {
  const inputId = useId();
  const reduced = useReducedMotion() ?? false;
  const {
    trackRef, dragRef, width, displayValue, fraction, overshoot, setOvershoot,
    rubberX, rubberScaleX, rubberScaleY, localFraction, updateFromFraction, finish,
  } = useSliderTrack(value, min, max, step, continuous, onValueChange, dir, reduced);
  const [pressed, setPressed] = useState(false);
  function release(event: PointerEvent<HTMLInputElement>, cancelled = false) {
    if (finish(event, cancelled)) setPressed(false);
  }
  const active = pressed && !disabled;

  return (
    <div
      data-slot="glass-slider"
      data-variant="thumbless"
      dir={dir}
      className={cn("flex w-full max-w-md flex-col gap-2", disabled && "opacity-50", className)}
    >
      {label && (
        <div className="flex items-center justify-between px-1 text-[13px] font-medium">
          <label htmlFor={id ?? inputId} className="text-neutral-900 dark:text-white">
            {label}
          </label>
          <output className="text-neutral-500 tabular-nums">{Math.round(displayValue)}</output>
        </div>
      )}
      <div className="flex items-center gap-4 text-neutral-500">
        {startIcon && <span aria-hidden className="relative z-10 flex shrink-0">{startIcon}</span>}
        <div
          ref={trackRef}
          className="relative flex min-w-0 flex-1 touch-pan-y items-center rounded-full select-none"
          style={{ height: THUMBLESS_AREA_HEIGHT }}
        >
          <motion.div
            aria-hidden
            animate={
              reduced
                ? { x: 0, scaleX: 1, scaleY: 1 }
                : { x: rubberX, scaleX: rubberScaleX, scaleY: rubberScaleY }
            }
            transition={
              reduced ? { duration: 0 } : overshoot !== 0 ? { duration: 0.04 } : RUBBER_SPRING
            }
            className="pointer-events-none flex w-full items-center"
          >
            <motion.div
              data-slot="glass-slider-track"
              animate={{ height: active ? 14 : 8 }}
              transition={reduced ? { duration: 0 } : BAR_SPRING}
              className={cn(
                "relative w-full overflow-hidden rounded-full bg-black/[0.1] shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] dark:bg-white/[0.15] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]",
                active &&
                  "shadow-[0_2px_10px_rgba(0,0,0,0.12),inset_0_0_0_0.5px_rgba(255,255,255,0.45)] dark:shadow-[0_2px_12px_rgba(0,0,0,0.4),inset_0_0_0_0.5px_rgba(255,255,255,0.28)]",
              )}
            >
              <div
                data-slot="glass-slider-range"
                style={{ width: `${fraction * 100}%` }}
                className="relative h-full rounded-full bg-[#3291ff]"
              >
                {/* subtle glass sheen while pressed */}
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-0 rounded-full bg-gradient-to-b from-white/45 via-white/10 to-transparent transition-opacity duration-150",
                    active ? "opacity-100" : "opacity-0",
                  )}
                />
              </div>
            </motion.div>
          </motion.div>

          <input
            {...props}
            id={id ?? inputId}
            type="range"
            min={min}
            max={max}
            step={step}
            value={displayValue}
            disabled={disabled}
            data-slot="glass-slider-input"
            onChange={(event) => onValueChange(event.currentTarget.valueAsNumber)}
            onPointerDown={(event) => {
              onPointerDown?.(event);
              if (
                event.defaultPrevented || disabled || !width ||
                event.button !== 0 || dragRef.current ||
                window.matchMedia("(forced-colors: active)").matches
              ) return;

              const at = localFraction(event);
              const nextValue = quantize(at, min, max, step);
              dragRef.current = {
                id: event.pointerId,
                x: at,
                start: at,
                before: value,
                moved: false,
                latest: nextValue,
              };
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
              setPressed(true);
              updateFromFraction(at);
            }}
            onPointerMove={(event) => {
              onPointerMove?.(event);
              const drag = dragRef.current;
              if (event.defaultPrevented || drag?.id !== event.pointerId) return;
              const delta = localFraction(event) - drag.x;
              if (Math.abs(delta) * width > 3) drag.moved = true;
              const raw = drag.start + delta;
              setOvershoot(raw < 0 ? raw : raw > 1 ? raw - 1 : 0);
              if (delta !== 0) updateFromFraction(raw);
            }}
            onPointerUp={(event) => {
              onPointerUp?.(event);
              release(event);
            }}
            onPointerCancel={(event) => {
              onPointerCancel?.(event);
              release(event, true);
            }}
            onLostPointerCapture={(event) => {
              onLostPointerCapture?.(event);
              release(event);
            }}
            className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer rounded-full opacity-0 outline-none disabled:cursor-not-allowed forced-colors:opacity-100"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-0 z-20 hidden h-0.5 w-3 rounded-full bg-ring/70 ltr:-translate-x-1/2 rtl:translate-x-1/2 peer-[:focus-visible:not(:active)]:block forced-colors:bg-[Highlight] forced-colors:[forced-color-adjust:none]"
            style={{ insetInlineStart: `${fraction * 100}%` }}
          />
        </div>
        {endIcon && <span aria-hidden className="relative z-10 flex shrink-0">{endIcon}</span>}
      </div>
    </div>
  );
}
