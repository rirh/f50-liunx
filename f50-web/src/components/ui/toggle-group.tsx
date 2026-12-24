"use client";

import * as React from "react";
import { toggleVariants } from "@/components/ui/toggle";
import { playSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";
import { type VariantProps } from "class-variance-authority";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";

const LazyGlassLens = React.lazy(() =>
  import("@/components/liquid-glass/glass-lens").then((m) => ({
    default: m.GlassLens,
  })),
);

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number;
    orientation?: "horizontal" | "vertical";
    glass?: boolean;
    value?: string | null;
  }
>({
  size: "default",
  variant: "default",
  spacing: 2,
  orientation: "horizontal",
  glass: false,
  value: null,
});

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = "horizontal",
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    spacing?: number;
    orientation?: "horizontal" | "vertical";
  }) {
  const isSingle = props.type === "single";
  const isWrap =
    typeof className === "string" && /(^|\s)flex-wrap(\s|$)/.test(className);
  const glass = isSingle && orientation === "horizontal" && !isWrap;

  const controlled =
    isSingle && "value" in props ? (props.value as string | undefined) : undefined;
  const initial =
    isSingle && "defaultValue" in props
      ? (props.defaultValue as string | undefined)
      : undefined;
  const [internal, setInternal] = React.useState<string | null>(initial ?? null);
  const activeValue = glass ? (controlled ?? internal ?? null) : null;

  const rootProps = isSingle
    ? {
        ...props,
        onValueChange: (next: string) => {
          if (next) {
            setInternal(next);
            playSound("tab", { volume: 0.65 });
          }
          (props as { onValueChange?: (v: string) => void }).onValueChange?.(
            next,
          );
        },
      }
    : props;

  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      data-glass-host={glass ? "" : undefined}
      style={glass ? undefined : ({ "--gap": spacing } as React.CSSProperties)}
      className={cn(
        glass
          ? "group/toggle-group relative isolate inline-flex w-fit max-w-full flex-row items-center gap-1 rounded-full bg-black/5 p-1 dark:bg-white/8"
          : "group/toggle-group flex w-fit flex-row items-center gap-[--spacing(var(--gap))] rounded-lg data-[size=sm]:rounded-[min(var(--radius-md),10px)] data-vertical:flex-col data-vertical:items-stretch",
        className,
      )}
      {...rootProps}
    >
      {glass && (
        <React.Suspense fallback={null}>
          <LazyGlassLens value={activeValue} />
        </React.Suspense>
      )}
      <ToggleGroupContext.Provider
        value={{ variant, size, spacing, orientation, glass, value: activeValue }}
      >
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

function ToggleGroupItem({
  className,
  children,
  variant = "default",
  size = "default",
  value,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext);

  if (context.glass) {
    const selected = context.value === value;
    const resolvedSize = context.size || size;
    return (
      <ToggleGroupPrimitive.Item
        data-slot="toggle-group-item"
        value={value}
        className={cn(
          "relative inline-flex min-w-0 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full font-semibold whitespace-nowrap outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-safe:transition-colors motion-safe:duration-200 [[data-glass-moving]_&]:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
          resolvedSize === "sm"
            ? "h-7 px-3 text-xs [&_svg]:size-3.5"
            : resolvedSize === "lg"
              ? "h-10 px-4 text-sm [&_svg]:size-4"
              : "h-8 px-3.5 text-[13px] [&_svg]:size-4",
          selected
            ? "text-neutral-900 [[data-glass-traveling]_&]:text-neutral-500 dark:text-white dark:[[data-glass-traveling]_&]:text-neutral-400"
            : "text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white",
          className,
        )}
        {...props}
      >
        {selected && (
          <span
            aria-hidden
            data-glass-highlight=""
            className="absolute inset-0 rounded-full bg-white [[data-glass-moving]_&]:opacity-0 dark:bg-neutral-700"
          />
        )}
        <span className="relative z-20 inline-flex min-w-0 items-center gap-1.5 truncate">
          {children}
        </span>
      </ToggleGroupPrimitive.Item>
    );
  }

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      value={value}
      className={cn(
        "shrink-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-2 focus:z-10 focus-visible:z-10 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-end]:pr-1.5 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-start]:pl-1.5 group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-lg group-data-vertical/toggle-group:data-[spacing=0]:first:rounded-t-lg group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-lg group-data-vertical/toggle-group:data-[spacing=0]:last:rounded-b-lg group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-l group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-t",
        toggleVariants({
          variant: context.variant || variant,
          size: context.size || size,
        }),
        className,
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  );
}

export { ToggleGroup, ToggleGroupItem };
