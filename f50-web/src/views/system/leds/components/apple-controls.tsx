import type { ReactNode } from "react";
import { GlassTabs } from "@/components/ui/glass-tab-bar";
import { Switch, type SwitchProps } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** Glass switch wrapper used by the LED settings list. */
export function AppleSwitch({ size = "md", ...props }: SwitchProps) {
  return <Switch size={size} {...props} />;
}

/** Glass segmented control used by the LED settings list. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
  className,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <GlassTabs
      aria-label={label}
      role="radiogroup"
      value={value}
      onValueChange={onChange}
      options={options.map((o) => ({
        value: o.value,
        label: o.label,
        disabled,
      }))}
      className={cn("w-full [&>button]:flex-1", className)}
    />
  );
}
