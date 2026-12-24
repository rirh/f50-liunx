"use client";

import {
  useId,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent,
} from "react";
import { drawTrack, scaleOptics } from "@/components/liquid-glass/controls/glass/draw";
import {
  PRESS,
  pressedLens,
  saturate,
  sliderOptics,
  stepSpring,
} from "@/components/liquid-glass/controls/glass/physics";
import { useGlassCanvas } from "@/components/liquid-glass/controls/glass/useGlassCanvas";
import { playSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";

const TRACK = { w: 137, h: 60 };
const KNOB = { w: 81, h: 51 };
const PAD = (TRACK.h - KNOB.h) / 2;
const TRAVEL = TRACK.w - KNOB.w - PAD * 2;
const MARGIN = { x: 60, top: 50, bottom: 130 };
const HEIGHTS = { sm: 22, md: 28, lg: 36, default: 28 };
const FLICK = { speed: 0.11, window: 80 };

type Drag = {
  id: number;
  startX: number;
  startPos: number;
  direction: number;
  position: number | null;
  trail: { x: number; time: number }[];
};

export type SwitchProps = Omit<ComponentProps<"button">, "children" | "onChange" | "value"> & {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onChange?: (checked: boolean) => void;
  size?: keyof typeof HEIGHTS;
  label?: string;
  description?: string;
  labelSide?: "left" | "right";
  theme?: "light" | "dark";
  color?: string;
  value?: string;
  lensScale?: number;
  refraction?: number;
  knobBounce?: number;
  sound?: boolean | "mechanical" | "glass" | "bubble";
};

export function Switch({
  checked,
  defaultChecked = false,
  onCheckedChange,
  onChange,
  size = "md",
  label,
  description,
  labelSide = "right",
  theme,
  color,
  lensScale = 1.55,
  refraction = 26,
  knobBounce = 0.3,
  sound = true,
  disabled,
  id,
  name,
  value = "on",
  form,
  className,
  style,
  onClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  ...props
}: SwitchProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const [local, setLocal] = useState(defaultChecked);
  const [fallbackPosition, setFallbackPosition] = useState<number | null>(null);
  const on = checked ?? local;
  const unit = HEIGHTS[size] / TRACK.h;
  const width = TRACK.w * unit;
  const height = TRACK.h * unit;
  const canvasWidth = (TRACK.w + MARGIN.x * 2) * unit;
  const canvasHeight = (TRACK.h + MARGIN.top + MARGIN.bottom) * unit;
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const motion = useRef({
    pos: { x: on ? 1 : 0, v: 0 },
    press: { x: 0, v: 0 },
  });

  const { canvasRef, invalidate, ready } = useGlassCanvas({
    width: canvasWidth,
    height: canvasHeight,
    unit,
    cursorLight: true,
    step(dt, reduced) {
      const { pos, press } = motion.current;
      const gesture = disabled ? null : drag.current;
      const target = gesture?.position ?? (on ? 1 : 0);
      if (reduced) {
        pos.x = target;
        press.x = gesture ? 1 : 0;
        pos.v = press.v = 0;
        return false;
      }
      const travelling = Math.abs(pos.x - target) > 0.08;
      const moving = gesture?.position != null
        ? stepSpring(pos, target, 40, 1, dt)
        : stepSpring(pos, target, 15, 1 - knobBounce, dt);
      const pressing = stepSpring(press, gesture || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
      return moving || pressing;
    },
    draw(bg, _fg, tokens) {
      const { pos, press } = motion.current;
      drawTrack(bg, {
        x: MARGIN.x * unit,
        y: (MARGIN.top + TRACK.h / 2) * unit,
        length: width,
        height,
        fillEnd: (MARGIN.x + TRACK.w) * unit,
        track: tokens.track,
        accent: color ?? tokens.accent,
        fillOpacity: saturate(pos.x),
      });
      const optics = scaleOptics(sliderOptics, (KNOB.h * lensScale) / 120);
      const lens = pressedLens(
        press.x,
        KNOB,
        { w: KNOB.w * lensScale, h: KNOB.h * lensScale },
        1,
        { ...optics, refraction, cornerRadius: 999 },
      );
      return {
        ...lens,
        x: MARGIN.x + PAD + KNOB.w / 2 + pos.x * TRAVEL,
        y: MARGIN.top + TRACK.h / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        frostCenter: "#ffffff",
        frostEdge: "#e9ebef",
      };
    },
  });

  function commit(next: boolean) {
    if (disabled || next === on) return;
    if (sound) {
      const preset = sound === "mechanical" ? "clack" : sound === "glass" ? "glint"
        : sound === "bubble" ? "plop" : next ? "toggleOn" : "toggleOff";
      playSound(preset, { volume: 0.75, pitch: sound === true ? 1 : next ? 1.12 : 0.82 });
    }
    if (checked === undefined) setLocal(next);
    (onCheckedChange ?? onChange)?.(next);
  }

  function release(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    drag.current = null;
    invalidate();
    setFallbackPosition(null);
    if (cancelled || event.defaultPrevented || current.position === null) return;

    const first = current.trail[0];
    const elapsed = event.timeStamp - first.time;
    const speed = elapsed > 0 && elapsed <= FLICK.window * 2
      ? ((event.clientX - first.x) * current.direction) / elapsed
      : 0;
    dragged.current = true;
    commit(Math.abs(speed) >= FLICK.speed ? speed > 0 : current.position > 0.5);
  }

  const control = (
    <button
      {...props}
      id={controlId}
      form={form}
      type="button"
      role="switch"
      aria-checked={on}
      data-slot="switch"
      data-theme={theme}
      data-size={size}
      data-state={on ? "checked" : "unchecked"}
      disabled={disabled}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 cursor-pointer touch-none rounded-full border-0 bg-transparent p-0 align-middle select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40",
        className,
      )}
      style={{ width, height, ...style }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (event.defaultPrevented || disabled || event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragged.current = false;
        drag.current = {
          id: event.pointerId,
          startX: event.clientX,
          startPos: on ? 1 : 0,
          direction: getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1,
          position: null,
          trail: [{ x: event.clientX, time: event.timeStamp }],
        };
        invalidate();
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        const current = drag.current;
        if (event.defaultPrevented || current?.id !== event.pointerId) return;
        const { trail } = current;
        trail.push({ x: event.clientX, time: event.timeStamp });
        while (trail.length > 2 && event.timeStamp - trail[0].time > FLICK.window) trail.shift();
        const dx = (event.clientX - current.startX) * current.direction;
        if (current.position === null && Math.abs(dx) < 3) return;
        current.position = saturate(current.startPos + dx / (TRAVEL * unit));
        if (!ready) setFallbackPosition(current.position);
        invalidate();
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
        release(event, true);
      }}
      onClick={(event) => {
        onClick?.(event);
        // a drag already committed on release, while keyboard and label clicks have no pointer
        const skip = dragged.current && event.detail > 0;
        dragged.current = false;
        if (!skip && !event.defaultPrevented) commit(!on);
      }}
    >
      <span
        aria-hidden
        data-slot="switch-track"
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full motion-safe:transition-colors forced-colors:block forced-colors:outline",
          !theme && "bg-[#c6c5c9] dark:bg-[#34353b]",
          theme === "light" && "bg-[#c6c5c9]",
          theme === "dark" && "bg-[#34353b]",
          ready && "hidden",
        )}
        style={{ backgroundColor: on ? color ?? "#3291ff" : undefined }}
      >
        <span
          data-slot="switch-thumb"
          data-state={on ? "checked" : "unchecked"}
          className={cn(
            "absolute rounded-full bg-white shadow-sm group-active/switch:bg-white/50 group-active/switch:backdrop-blur-sm motion-safe:group-active/switch:scale-125 forced-colors:bg-[ButtonText] forced-colors:[forced-color-adjust:none]",
            fallbackPosition === null && "motion-safe:transition-[inset-inline-start,scale,background-color]",
          )}
          style={{
            top: PAD * unit,
            insetInlineStart: (PAD + (fallbackPosition ?? Number(on)) * TRAVEL) * unit,
            width: KNOB.w * unit,
            height: KNOB.h * unit,
          }}
        />
      </span>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute max-w-none rtl:-scale-x-100 forced-colors:hidden"
        style={{
          left: -MARGIN.x * unit,
          top: -MARGIN.top * unit,
          width: canvasWidth,
          height: canvasHeight,
        }}
      />
    </button>
  );

  return (
    <>
      {label ? (
        <span className={cn("inline-flex items-center gap-3", labelSide === "left" && "flex-row-reverse")}>
          {control}
          <label
            htmlFor={controlId}
            className={cn("relative flex flex-col select-none", disabled ? "opacity-50" : "cursor-pointer")}
          >
            <span className="text-[13px] font-medium">{label}</span>
            {description && <span className="text-xs text-muted-foreground">{description}</span>}
          </label>
        </span>
      ) : control}
      {name && on && <input type="hidden" name={name} value={value} form={form} disabled={disabled} />}
    </>
  );
}
