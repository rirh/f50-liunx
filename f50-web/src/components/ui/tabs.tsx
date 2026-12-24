"use client";

import * as React from "react";
import { playSound } from "@/lib/sounds";
import { cn } from "@/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import { Tabs as TabsPrimitive } from "radix-ui";

const LazyGlassLens = React.lazy(() =>
  import("@/components/liquid-glass/glass-lens").then((m) => ({
    default: m.GlassLens,
  })),
);

const TabsContext = React.createContext<{
  value: string | null;
  variant: "default" | "line";
}>({ value: null, variant: "default" });

function Tabs({
  className,
  orientation = "horizontal",
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [internal, setInternal] = React.useState<string | null>(
    defaultValue ?? null,
  );
  const current = value !== undefined ? value : internal;

  return (
    <TabsContext.Provider value={{ value: current ?? null, variant: "default" }}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next) => {
          setInternal(next);
          playSound("tab", { volume: 0.65 });
          onValueChange?.(next);
        }}
        className={cn(
          "group/tabs flex gap-2 data-horizontal:flex-col",
          className,
        )}
        {...props}
      />
    </TabsContext.Provider>
  );
}

const tabsListVariants = cva(
  "group/tabs-list relative isolate inline-flex w-fit max-w-full items-center gap-1 text-muted-foreground group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "rounded-full bg-black/5 p-1 dark:bg-white/8",
        line: "gap-1 bg-transparent p-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  const ctx = React.useContext(TabsContext);
  const resolvedVariant = variant ?? "default";
  const glass = resolvedVariant === "default";

  return (
    <TabsContext.Provider
      value={{ value: ctx.value, variant: resolvedVariant }}
    >
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={resolvedVariant}
        data-glass-host={glass ? "" : undefined}
        className={cn(tabsListVariants({ variant: resolvedVariant }), className)}
        {...props}
      >
        {glass && (
          <React.Suspense fallback={null}>
            <LazyGlassLens value={ctx.value} />
          </React.Suspense>
        )}
        {children}
      </TabsPrimitive.List>
    </TabsContext.Provider>
  );
}

function TabsTrigger({
  className,
  children,
  value,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const ctx = React.useContext(TabsContext);
  const glass = ctx.variant === "default";
  const selected = glass && ctx.value === value;

  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      value={value}
      className={cn(
        glass
          ? "relative inline-flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-safe:transition-colors motion-safe:duration-200 [[data-glass-moving]_&]:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          : "relative inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 after:absolute after:inset-x-0 after:bottom-[-5px] after:h-0.5 after:bg-foreground after:opacity-0 after:transition-opacity data-[state=active]:text-foreground data-[state=active]:after:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        glass &&
          (selected
            ? "text-neutral-900 [[data-glass-traveling]_&]:text-neutral-500 dark:text-white dark:[[data-glass-traveling]_&]:text-neutral-400"
            : "text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"),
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
    </TabsPrimitive.Trigger>
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
