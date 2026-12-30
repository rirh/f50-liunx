import { Button } from "@/components/ui/button";
import { SweepShine } from "@/components/ui/sweep-shine";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAtom } from "jotai";
import {
  ArrowRightIcon,
  GlobeIcon,
  ShieldBanIcon,
  ZapIcon,
} from "lucide-react";
import { NodeFlag } from "./node-flag";
import { NodeGroup } from "./node-group";
import { routingLabel } from "../lib/configs";
import { plainName } from "../lib/country";
import { latencyTone } from "../lib/format";
import { groupTypeLabel, RESERVED_OUTBOUNDS } from "../lib/route-doc";
import { useGroupSelect, useGroupTest } from "../queries";
import { outboundLabel } from "../rules/outbound";
import { foldedAtom } from "../store";
import type { GroupNode, GroupStatus, Routing } from "../types";

function delayText(n: GroupNode) {
  if (!n.alive) return t("proxy.node.timeout");
  return n.delay_ms === null ? null : `${n.delay_ms} ms`;
}

/** The 策略组 of the config in effect: who each one uses, the delays, and the pick for 手动选择. */
export function GroupsStatus({
  groups,
  routing,
}: {
  groups: GroupStatus[];
  routing: Routing;
}) {
  const [folded, setFolded] = useAtom(foldedAtom);
  if (!groups.length) return null;
  const single = groups.length === 1;
  return (
    <section aria-label={t("proxy.groups.title")}>
      <div
        className={cn(
          "grid items-start gap-2.5",
          groups.length === 2
            ? "lg:grid-cols-2"
            : groups.length >= 3 && "lg:grid-cols-2 2xl:grid-cols-3",
        )}
      >
        {groups.map((g) => (
          <GroupBox
            key={g.name}
            group={g}
            wide={single}
            note={
              routing !== "rule"
                ? t("proxy.groups.idle", { mode: routingLabel(routing) })
                : null
            }
            open={!folded[`group:${g.name}`]}
            onOpenChange={(open) =>
              setFolded((f) => ({ ...f, [`group:${g.name}`]: !open }))
            }
          />
        ))}
      </div>
    </section>
  );
}

function GroupBox({
  group,
  wide,
  note,
  open,
  onOpenChange,
}: {
  group: GroupStatus;
  wide: boolean;
  note: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const test = useGroupTest();
  const select = useGroupSelect();
  const pick = group.type === "select";
  const current = group.nodes.find((n) => n.name === group.selected);
  const delay = current && delayText(current);
  const description = [
    groupTypeLabel(group.type),
    group.selected &&
      t("proxy.groups.current", {
        name: outboundLabel(group.selected) + (delay ? ` · ${delay}` : ""),
      }),
    note,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <NodeGroup
      title={group.name}
      description={description}
      open={open}
      onOpenChange={onOpenChange}
      actions={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("proxy.groups.test", { name: group.name })}
          disabled={test.isPending}
          aria-busy={test.isPending}
          onClick={() => test.mutate(group.name)}
          className={cn(
            "text-muted-foreground hover:text-primary",
            test.isPending && "text-primary",
          )}
        >
          <ZapIcon
            className={cn("size-3.5", test.isPending && "animate-pulse")}
          />
        </Button>
      }
    >
      <div
        className={cn(
          "divide-y divide-border/60",
          wide &&
            "md:grid md:grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] md:gap-1.5 md:divide-y-0 md:p-2",
        )}
      >
        {group.nodes.map((n) => {
          const isBuiltin = RESERVED_OUTBOUNDS.includes(n.name);
          const selected = n.name === group.selected;
          const text = isBuiltin ? null : delayText(n);
          const choose = () =>
            pick &&
            !selected &&
            !select.isPending &&
            select.mutate({ group: group.name, node: n.name });
          return (
            <div
              key={n.name}
              role={pick ? "button" : undefined}
              tabIndex={pick ? 0 : undefined}
              aria-pressed={pick ? selected : undefined}
              aria-disabled={pick ? select.isPending : undefined}
              onClick={choose}
              onKeyDown={(e) => {
                if (pick && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  choose();
                }
              }}
              className={cn(
                "flex min-h-9 items-center gap-2 px-3.5 py-1.5 outline-none",
                wide && "md:rounded-lg md:px-2.5",
                pick && "focus-visible:bg-muted/60",
                selected
                  ? cn(
                      "bg-primary/[0.08]",
                      wide &&
                        "md:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_24%,transparent)]",
                    )
                  : cn(
                      wide && "md:bg-muted/40",
                      pick && "cursor-pointer hover:bg-muted/60",
                    ),
              )}
            >
              {n.name === "block" ? (
                <ShieldBanIcon className="size-3.5 shrink-0 text-destructive" />
              ) : n.name === "direct" ? (
                <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : n.name === "proxy" ? (
                <GlobeIcon className="size-3.5 shrink-0 text-primary" />
              ) : (
                <NodeFlag name={n.name} className="h-3.5 w-5" />
              )}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[13px]",
                  selected && "font-medium text-primary",
                  n.name === "block" && "text-destructive",
                  !isBuiltin && !n.alive && "text-muted-foreground",
                )}
              >
                {isBuiltin ? outboundLabel(n.name) : plainName(n.name)}
              </span>
              {test.isPending ? (
                <SweepShine className="text-[11px]">
                  {t("proxy.node.testing")}
                </SweepShine>
              ) : (
                text && (
                  <span
                    className={cn(
                      "text-[11px] tabular-nums",
                      n.delay_ms === null || !n.alive
                        ? "text-destructive"
                        : latencyTone(n.delay_ms),
                    )}
                  >
                    {text}
                  </span>
                )
              )}
            </div>
          );
        })}
      </div>
    </NodeGroup>
  );
}
