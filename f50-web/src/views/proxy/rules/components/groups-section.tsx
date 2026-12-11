import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  DEFAULT_INTERVAL,
  filterRegex,
  GROUP_TYPES,
  groupMembers,
  groupNameProblem,
  groupTypeHint,
  groupTypeLabel,
  type GroupType,
  MIN_INTERVAL,
  RESERVED_OUTBOUNDS,
  type RouteGroup,
} from "../../lib/route-doc";
import { outboundLabel } from "../outbound";

const GROUP_BUILTIN_ORDER = ["block", "direct", "proxy"] as const;

function nextGroupName(
  groups: RouteGroup[],
  nodes: string[],
  prefix?: string,
) {
  const taken = new Set([...groups.map((g) => g.name), ...nodes]);
  for (let i = 1; ; i++) {
    const name = prefix ? `${prefix} ${i}` : t("proxy.rules.groups.nth", { n: i });
    if (!taken.has(name)) return name;
  }
}

export function GroupsSection({
  groups,
  nodes,
  onChange,
  onRename,
  onRemove,
  readOnly = false,
  embedded = false,
}: {
  groups: RouteGroup[];
  nodes: string[];
  onChange: (groups: RouteGroup[]) => void;
  onRename: (index: number, from: string, to: string) => void;
  onRemove: (index: number) => void;
  readOnly?: boolean;
  embedded?: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const add = (type: GroupType) => {
    const name = nextGroupName(
      groups,
      nodes,
      type === "fallback" ? "故障转移" : undefined,
    );
    onChange([...groups, { name, type, nodes: [] }]);
    setOpen(groups.length);
  };
  const patch = (i: number, next: RouteGroup) =>
    onChange(groups.map((g, j) => (j === i ? next : g)));

  const actions = !readOnly && (
    <div className="flex gap-1.5">
      <Button size="sm" variant="secondary" onClick={() => add("fallback")}>
        <ShieldCheckIcon data-icon="inline-start" />
        {t("proxy.rules.groups.addFallback")}
      </Button>
      <Button size="sm" variant="outline" onClick={() => add("select")}>
        <PlusIcon data-icon="inline-start" />
        {t("proxy.rules.groups.addGroup")}
      </Button>
    </div>
  );

  const body = (
    <>
      {groups.length === 0 && (
        <p className="px-4 py-4 text-center text-sm text-muted-foreground">
          {t("proxy.rules.groups.empty")}
        </p>
      )}
      <div className={cn("divide-y empty:hidden", embedded ? "rounded-lg border" : "border-y")}>
        {groups.map((g, i) => {
          const members = groupMembers(g, nodes);
          const expanded = open === i;
          return (
            <div key={i}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : i)}
                className="flex min-h-11 w-full items-center gap-2.5 px-4 text-left text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted/60"
              >
                <ChevronDownIcon
                  className={cn(
                    "size-4 shrink-0 text-primary transition-transform duration-200 motion-reduce:transition-none",
                    !expanded && "-rotate-90",
                  )}
                />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {g.name}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-xs",
                    members.length
                      ? "text-muted-foreground"
                      : "text-destructive",
                  )}
                >
                  {groupTypeLabel(g.type)} ·{" "}
                  {members.length
                    ? t("proxy.rules.groups.members", {
                        count: members.length,
                      })
                    : t("proxy.rules.groups.noMembers")}
                </span>
              </button>
              {expanded && (
                <GroupEditor
                  group={g}
                  others={groups.filter((_, j) => j !== i).map((x) => x.name)}
                  nodes={nodes}
                  readOnly={readOnly}
                  onChange={(next) => patch(i, next)}
                  onRename={(to) => onRename(i, g.name, to)}
                  onRemove={() => {
                    setOpen(null);
                    onRemove(i);
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="flex flex-col gap-3">
        {actions && <div className="flex justify-end">{actions}</div>}
        {body}
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("proxy.groups.title")}</CardTitle>
        {actions && <CardAction>{actions}</CardAction>}
      </CardHeader>
      <CardContent className="px-0">{body}</CardContent>
    </Card>
  );
}

function GroupEditor({
  group,
  others,
  nodes,
  readOnly,
  onChange,
  onRename,
  onRemove,
}: {
  group: RouteGroup;
  others: string[];
  nodes: string[];
  readOnly: boolean;
  onChange: (group: RouteGroup) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const picked = group.nodes ?? [];
  const re = group.filter ? filterRegex(group.filter) : null;
  const matched = re ? nodes.filter((n) => re.test(n)) : [];
  const timed = group.type !== "select";
  const filterId = useId();
  const typeId = useId();

  const togglePick = (name: string) => {
    if (readOnly) return;
    onChange({
      ...group,
      nodes: picked.includes(name)
        ? picked.filter((n) => n !== name)
        : [...picked, name],
    });
  };

  const movePick = (index: number, delta: -1 | 1) => {
    if (readOnly) return;
    const target = index + delta;
    if (target < 0 || target >= picked.length) return;
    const next = [...picked];
    [next[index], next[target]] = [next[target], next[index]];
    onChange({ ...group, nodes: next });
  };

  const available = nodes.filter((n) => !picked.includes(n));
  const availableBuiltins = GROUP_BUILTIN_ORDER.filter(
    (b) => !picked.includes(b),
  );
  const effectiveOrder = re ? groupMembers(group, nodes) : [];

  return (
    <div className="flex flex-col gap-4 bg-muted/30 px-4 py-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <CommitField
          label={t("proxy.rules.groups.name")}
          value={group.name}
          disabled={readOnly}
          problem={(v) => groupNameProblem(v, others, nodes)}
          onCommit={(v) => onRename(v.trim())}
        />
        <Field>
          <FieldLabel htmlFor={typeId}>
            {t("proxy.rules.groups.type")}
          </FieldLabel>
          <Select
            disabled={readOnly}
            value={group.type}
            onValueChange={(v) => {
              const next: RouteGroup = {
                ...group,
                type: v as RouteGroup["type"],
              };
              if (v === "select") delete next.interval;
              onChange(next);
            }}
          >
            <SelectTrigger id={typeId} className="w-full">
              <SelectValue>{groupTypeLabel(group.type)}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper">
              {GROUP_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  <span className="flex flex-col">
                    <span>{groupTypeLabel(type)}</span>
                    <span className="text-xs text-muted-foreground">
                      {groupTypeHint(type)}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <Field>
        <FieldLabel>{t("proxy.rules.groups.nodes")}</FieldLabel>
        {picked.length > 0 && (
          <div className="flex flex-col gap-1">
            {picked.map((n, idx) => {
              const builtin = RESERVED_OUTBOUNDS.includes(n);
              const gone = !builtin && !nodes.includes(n);
              return (
                <div
                  key={n}
                  className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs"
                >
                  {group.type === "fallback" ? (
                    <Badge variant={idx === 0 ? "default" : "secondary"}>
                      {idx === 0
                        ? t("proxy.rules.groups.primary")
                        : t("proxy.rules.groups.backup", { n: idx })}
                    </Badge>
                  ) : (
                    <span className="w-5 text-center text-muted-foreground tabular-nums">
                      {idx + 1}
                    </span>
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate font-medium",
                      n === "block" && "text-destructive",
                      gone && "text-destructive line-through",
                    )}
                  >
                    {outboundLabel(n)}
                  </span>
                  {!readOnly && (
                    <>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("proxy.rules.groups.moveUp")}
                        disabled={idx === 0}
                        onClick={() => movePick(idx, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("proxy.rules.groups.moveDown")}
                        disabled={idx === picked.length - 1}
                        onClick={() => movePick(idx, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        onClick={() => togglePick(n)}
                      >
                        <XIcon />
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!readOnly && availableBuiltins.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-[11px] text-muted-foreground">
              {t("proxy.rules.groups.builtinActions")}:
            </span>
            {availableBuiltins.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => togglePick(b)}
                className={cn(
                  "flex h-7 items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  b === "block"
                    ? "border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15"
                    : "border-border/70 bg-muted/60 text-foreground hover:bg-muted",
                )}
              >
                + {outboundLabel(b)}
              </button>
            ))}
          </div>
        )}
        {!readOnly && available.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {available.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => togglePick(n)}
                className="flex h-7 items-center gap-1 rounded-md bg-secondary px-2 text-xs text-secondary-foreground outline-none hover:bg-secondary/80 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                + {n}
              </button>
            ))}
          </div>
        )}
        {!nodes.length && !picked.length && (
          <span className="text-xs text-muted-foreground">
            {t("proxy.rules.groups.noNodes")}
          </span>
        )}
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={(Boolean(group.filter) && !re) || undefined}>
          <FieldLabel htmlFor={filterId}>
            {t("proxy.rules.groups.filter")}
          </FieldLabel>
          <Input
            id={filterId}
            disabled={readOnly}
            value={group.filter ?? ""}
            placeholder={t("proxy.rules.groups.filterPlaceholder")}
            spellCheck={false}
            autoCapitalize="off"
            aria-invalid={(Boolean(group.filter) && !re) || undefined}
            className="font-mono text-xs"
            onChange={(e) => {
              const next: RouteGroup = { ...group, filter: e.target.value };
              if (!e.target.value) delete next.filter;
              onChange(next);
            }}
          />
          {group.filter && (
            <>
              <p
                className={cn(
                  "text-xs",
                  re ? "text-muted-foreground" : "text-destructive",
                )}
              >
                {!re
                  ? t("proxy.rules.groups.filterBad")
                  : matched.length
                    ? t("proxy.rules.groups.filterMatched", {
                        count: matched.length,
                        names: matched.join(t("proxy.listSep")),
                      })
                    : t("proxy.rules.groups.filterNone")}
              </p>
              {re && effectiveOrder.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("proxy.rules.groups.resolvedOrder", {
                    order: effectiveOrder.map(outboundLabel).join(" → "),
                  })}
                </p>
              )}
            </>
          )}
        </Field>
        {timed && (
          <CommitField
            label={t("proxy.rules.groups.interval")}
            value={String(group.interval ?? DEFAULT_INTERVAL)}
            disabled={readOnly}
            inputMode="numeric"
            problem={(v) =>
              /^\d+$/.test(v.trim()) && Number(v) >= MIN_INTERVAL
                ? null
                : t("proxy.rules.groups.intervalMin", { n: MIN_INTERVAL })
            }
            onCommit={(v) => {
              const interval = Number(v.trim());
              const next: RouteGroup = { ...group, interval };
              if (interval === DEFAULT_INTERVAL) delete next.interval;
              onChange(next);
            }}
          />
        )}
      </div>
      {!readOnly && (
        <div>
          <Button size="sm" variant="destructive" onClick={onRemove}>
            <Trash2Icon data-icon="inline-start" />
            {t("proxy.rules.groups.delete")}
          </Button>
        </div>
      )}
    </div>
  );
}

function CommitField({
  label,
  value,
  disabled,
  inputMode,
  problem,
  onCommit,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  problem: (value: string) => string | null;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const text = draft ?? value;
  const error = draft !== null ? problem(draft) : null;
  const commit = () => {
    if (draft !== null && !problem(draft) && draft.trim() !== value)
      onCommit(draft);
    setDraft(null);
  };
  return (
    <Field data-invalid={Boolean(error) || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        disabled={disabled}
        value={text}
        inputMode={inputMode}
        spellCheck={false}
        autoCapitalize="off"
        aria-invalid={Boolean(error) || undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
          if (e.key === "Escape") setDraft(null);
        }}
      />
      {error && (
        <FieldError>{t("proxy.rules.groups.revert", { error })}</FieldError>
      )}
    </Field>
  );
}
