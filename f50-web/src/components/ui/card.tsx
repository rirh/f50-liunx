import * as React from "react";
import { cn } from "@/lib/utils";
import { getSvgPath } from "figma-squircle";

export type CardVariant = "default" | "glass";

export type CardProps = React.ComponentProps<"div"> & {
  size?: "default" | "sm";
  variant?: CardVariant;
  cornerRadius?: number;
  cornerSmoothing?: number;
};

function mergeRefs<T>(...refs: Array<React.Ref<T> | undefined>) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === "function") ref(node);
      else (ref as React.MutableRefObject<T | null>).current = node;
    }
  };
}

function Card({
  ref,
  className,
  style,
  size = "default",
  variant = "default",
  cornerRadius,
  cornerSmoothing = 1,
  children,
  ...props
}: CardProps) {
  const innerRef = React.useRef<HTMLDivElement>(null);
  const [box, setBox] = React.useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });

  const isGlass = variant === "glass";
  const radius = cornerRadius ?? (size === "sm" ? 18 : 22);
  const disableSquircle =
    typeof className === "string" &&
    /(^|\s)(?:[a-z0-9-]+:)*rounded-none(\s|$)/.test(className);

  React.useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el || disableSquircle) return;
    const measure = () => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [disableSquircle]);

  const clipPath = React.useMemo(() => {
    if (disableSquircle || box.w <= 0 || box.h <= 0) return undefined;
    const r = Math.min(radius, box.w / 2, box.h / 2);
    const d = getSvgPath({
      width: box.w,
      height: box.h,
      cornerRadius: r,
      cornerSmoothing,
    });
    return `path('${d}')`;
  }, [box.w, box.h, radius, cornerSmoothing, disableSquircle]);

  return (
    <div
      ref={mergeRefs(ref, innerRef)}
      data-slot="card"
      data-size={size}
      data-variant={variant}
      style={{
        borderRadius: disableSquircle ? undefined : `${radius}px`,
        clipPath,
        ...style,
      }}
      className={cn(
        "group/card relative flex flex-col gap-(--card-spacing) overflow-hidden py-(--card-spacing) text-sm text-card-foreground [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-data-[slot=card-media]:pt-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0",
        isGlass
          ? "bg-white/62 backdrop-blur-2xl backdrop-saturate-180 shadow-[inset_0_1px_0_rgba(255,255,255,0.85),inset_0_0_0_1px_rgba(255,255,255,0.45)] dark:bg-[#1E1E22]/60 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.2),inset_0_0_0_1px_rgba(255,255,255,0.12)]"
          : "bg-card shadow-[inset_0_0_0_1px_rgba(0,0,0,0.05)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]",
        className,
      )}
      {...props}
    >
      {isGlass ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(145deg,rgba(255,255,255,0.42)_0%,rgba(255,255,255,0.06)_42%,transparent_65%,rgba(255,255,255,0.16)_100%)] dark:bg-[linear-gradient(145deg,rgba(255,255,255,0.14)_0%,rgba(255,255,255,0.02)_42%,transparent_65%,rgba(255,255,255,0.07)_100%)]"
        />
      ) : null}
      {children}
    </div>
  );
}

function CardMedia({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-media"
      className={cn("relative w-full overflow-hidden", className)}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header relative grid auto-rows-min items-start gap-1 px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "font-heading text-base leading-snug font-semibold group-data-[size=sm]/card:text-sm",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className,
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("relative px-(--card-spacing)", className)}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "relative flex items-center bg-muted/60 p-(--card-spacing)",
        className,
      )}
      {...props}
    />
  );
}

export {
  Card,
  CardMedia,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
};
