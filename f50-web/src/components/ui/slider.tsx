"use client";

import * as React from "react";
import { GlassSlider } from "@/components/ui/glass-slider";
import { cn } from "@/lib/utils";

type SliderProps = {
  value?: number[];
  defaultValue?: number[];
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  onValueChange?: (value: number[]) => void;
  onValueCommit?: (value: number[]) => void;
};

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  onValueChange,
  onValueCommit,
  ...props
}: SliderProps) {
  const [internal, setInternal] = React.useState(defaultValue?.[0] ?? min);
  const current = value?.[0] ?? internal;
  const commitOnly = Boolean(onValueCommit && !onValueChange);

  return (
    <GlassSlider
      value={current}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      continuous={!commitOnly}
      className={cn("w-full", className)}
      onValueChange={(next) => {
        if (value === undefined) setInternal(next);
        onValueChange?.([next]);
        if (commitOnly) onValueCommit?.([next]);
      }}
      onPointerUp={() => {
        if (!commitOnly && onValueCommit) onValueCommit([current]);
      }}
      {...props}
    />
  );
}

export { Slider };
