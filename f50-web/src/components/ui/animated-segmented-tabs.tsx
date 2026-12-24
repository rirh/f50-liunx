import * as React from "react";
import { GlassTabs } from "@/components/ui/glass-tab-bar";
import { cn } from "@/lib/utils";
import { Tabs as TabsPrimitive } from "radix-ui";

export type AnimatedSegmentedTabsOption<TValue extends string = string> = {
  label: React.ReactNode;
  tooltip?: React.ReactNode;
  value: TValue;
  disabled?: boolean;
};

type AnimatedSegmentedTabsProps<TValue extends string = string> = Omit<
  React.ComponentProps<typeof TabsPrimitive.Root>,
  "onValueChange" | "value"
> & {
  label: string;
  options: readonly AnimatedSegmentedTabsOption<TValue>[];
  value: TValue;
  onValueChange: (value: TValue) => void;
  listClassName?: string;
  triggerClassName?: string;
  highlightClassName?: string;
};

export function AnimatedSegmentedTabs<TValue extends string = string>({
  label,
  options,
  value,
  onValueChange,
  children,
  className,
  listClassName,
  triggerClassName: _triggerClassName,
  highlightClassName: _highlightClassName,
  ...props
}: AnimatedSegmentedTabsProps<TValue>) {
  const compact =
    typeof listClassName === "string" &&
    /\bh-(?:6|7|7\.5)\b/.test(listClassName);

  const glassOptions = React.useMemo(
    () =>
      options.map((option) => ({
        value: option.value,
        label: option.label,
        disabled: option.disabled,
        title: typeof option.tooltip === "string" ? option.tooltip : undefined,
      })),
    [options],
  );

  return (
    <TabsPrimitive.Root
      data-slot="animated-segmented-tabs"
      value={value}
      onValueChange={(nextValue) => {
        const option = options.find((item) => item.value === nextValue);
        if (option) onValueChange(option.value);
      }}
      className={cn("shrink-0", className)}
      {...props}
    >
      <GlassTabs
        aria-label={label}
        role="tablist"
        size={compact ? "sm" : "md"}
        options={glassOptions}
        value={value}
        onValueChange={onValueChange}
        className={listClassName}
      />
      {children}
    </TabsPrimitive.Root>
  );
}
