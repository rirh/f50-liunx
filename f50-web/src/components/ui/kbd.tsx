import * as React from "react";
import { cn } from "@/lib/utils";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-6 w-fit min-w-6 items-center justify-center gap-1 rounded-lg border border-black/[0.08] bg-[#F4F4F9] px-1.5 font-sans text-xs font-medium text-foreground/80 shadow-[0_1px_0_rgba(0,0,0,0.06),inset_0_0.5px_0_rgba(255,255,255,0.9)] select-none dark:border-white/[0.1] dark:bg-[#262626] dark:shadow-[0_1px_0_rgba(0,0,0,0.5),inset_0_0.5px_0_rgba(255,255,255,0.07)] [&_svg:not([class*='size-'])]:size-3",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
