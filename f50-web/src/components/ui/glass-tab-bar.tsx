"use client";

import { lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { playSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";

const LazyGlassLens = lazy(() =>
  import("@/components/liquid-glass/glass-lens").then((m) => ({
    default: m.GlassLens,
  })),
);

export type GlassTabOption<T extends string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
  id?: string;
  "aria-controls"?: string;
  "aria-label"?: string;
};

export type GlassTabsProps<T extends string> = Omit<ComponentProps<"div">, "children" | "role"> & {
  "aria-label": string;
  role?: "radiogroup" | "tablist";
  options: readonly GlassTabOption<T>[];
  value: T | null;
  onValueChange: (value: T) => void;
  name?: string;
  sound?: boolean;
  size?: "sm" | "md" | "lg";
};

const sizes = {
  sm: "h-7 gap-1.5 px-3 text-xs [&_svg]:size-3.5",
  md: "h-8 gap-1.5 px-3.5 text-[13px] [&_svg]:size-4",
  lg: "h-10 gap-2 px-4 text-sm [&_svg]:size-4",
};

export function GlassTabs<T extends string>({
  options,
  value,
  onValueChange,
  sound = true,
  name,
  role = "radiogroup",
  size = "md",
  className,
  onKeyDown,
  ...props
}: GlassTabsProps<T>) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const tabs = role === "tablist";

  return (
    <div
      {...props}
      role={role}
      data-glass-host=""
      data-slot="glass-tabs"
      className={cn(
        "relative isolate inline-flex max-w-full items-center gap-1 rounded-full bg-black/5 p-1 dark:bg-white/8",
        className,
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;

        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"], button[role="tab"]'),
        );
        const current = buttons.findIndex((button) => button === event.target);
        if (current < 0) return;

        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        let next: number;
        switch (event.key) {
          case "ArrowRight":
            next = current + (rtl ? -1 : 1);
            break;
          case "ArrowLeft":
            next = current + (rtl ? 1 : -1);
            break;
          case "ArrowDown":
            next = current + 1;
            break;
          case "ArrowUp":
            next = current - 1;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = buttons.length - 1;
            break;
          default:
            return;
        }

        event.preventDefault();
        const target = buttons[(next + buttons.length) % buttons.length];
        target.focus();
        target.click();
      }}
    >
      <Suspense fallback={null}>
        <LazyGlassLens value={value} />
      </Suspense>
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={option.value}
            id={option.id}
            type="button"
            disabled={option.disabled}
            role={tabs ? "tab" : "radio"}
            aria-selected={tabs ? selected : undefined}
            aria-checked={tabs ? undefined : selected}
            aria-controls={option["aria-controls"]}
            aria-label={option["aria-label"]}
            title={
              option.title ??
              (option.label == null ? option["aria-label"] : undefined)
            }
            tabIndex={Math.max(0, selectedIndex) === index ? 0 : -1}
            className={cn(
              "relative inline-flex min-w-0 cursor-pointer items-center justify-center rounded-full font-semibold whitespace-nowrap outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-safe:transition-colors motion-safe:duration-200 [[data-glass-moving]_&]:transition-none [&_svg]:shrink-0",
              sizes[size],
              selected
                ? "text-neutral-900 [[data-glass-traveling]_&]:text-neutral-500 dark:text-white dark:[[data-glass-traveling]_&]:text-neutral-400"
                : "text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white",
            )}
            onClick={(event) => {
              if (option.disabled) return;
              event.currentTarget.focus({ preventScroll: true });
              if (!selected) {
                if (sound) playSound("tab", { volume: 0.65 });
                onValueChange(option.value);
              }
            }}
          >
            {selected && (
              <span
                aria-hidden
                data-glass-highlight=""
                className="absolute inset-0 rounded-full bg-white [[data-glass-moving]_&]:opacity-0 dark:bg-neutral-700"
              />
            )}
            {option.icon && <span aria-hidden className="relative z-20 flex shrink-0">{option.icon}</span>}
            {option.label != null && <span className="relative z-20 min-w-0 truncate">{option.label}</span>}
          </button>
        );
      })}
      {name && selectedIndex >= 0 && <input type="hidden" name={name} value={value ?? ""} />}
    </div>
  );
}
