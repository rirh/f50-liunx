import { useState } from "react";
import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { ArrowDownIcon, ArrowUpIcon, ShieldAlertIcon } from "lucide-react";
import { OutboundSelect } from "./outbound-select";
import type { RouteDoc, RouteGroup } from "../../lib/route-doc";
import { extractPolicies, replacePolicy } from "../../lib/shadowrocket";
import { outboundLabel } from "../outbound";

export function ReplacePolicyDialog({
  open,
  onOpenChange,
  doc,
  groups,
  nodes,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: RouteDoc;
  groups: string[];
  nodes: string[];
  onApply: (next: RouteDoc) => void;
}) {
  const policies = extractPolicies(doc, groups, nodes);
  const [fallbackFor, setFallbackFor] = useState<string | null>(null);
  const [groupName, setGroupName] = useState("");
  const [pickedNodes, setPickedNodes] = useState<string[]>([]);

  const startFallback = (policy: string) => {
    const taken = new Set([...groups, ...nodes]);
    let candidate = `${policy}-故障转移`;
    if (taken.has(candidate)) {
      for (let i = 2; ; i++) {
        if (!taken.has(`${policy}-故障转移${i}`)) {
          candidate = `${policy}-故障转移${i}`;
          break;
        }
      }
    }
    setFallbackFor(policy);
    setGroupName(candidate);
    setPickedNodes(nodes.slice(0, 3));
  };

  const toggleNode = (name: string) => {
    setPickedNodes((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name],
    );
  };

  const moveNode = (index: number, delta: -1 | 1) => {
    setPickedNodes((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
  };

  const handleReplace = (from: string, to: string) => {
    if (from === to) return;
    onApply(replacePolicy(doc, from, to));
    toast.success(
      t("proxy.rules.replaceDialog.replaced", {
        from: outboundLabel(from),
        to: outboundLabel(to),
      }),
    );
  };

  const createFallbackAndReplace = () => {
    const clean = groupName.trim();
    if (!fallbackFor || !clean || pickedNodes.length === 0) return;
    const newGroup: RouteGroup = {
      name: clean,
      type: "fallback",
      nodes: pickedNodes,
    };
    const nextDoc = replacePolicy(
      { ...doc, groups: [...(doc.groups ?? []), newGroup] },
      fallbackFor,
      clean,
    );
    onApply(nextDoc);
    toast.success(
      t("proxy.rules.replaceDialog.replaced", {
        from: outboundLabel(fallbackFor),
        to: clean,
      }),
    );
    setFallbackFor(null);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setFallbackFor(null);
        onOpenChange(next);
      }}
      title={t("proxy.rules.replaceDialog.title")}
      size="lg"
    >
      <div className="flex flex-col gap-3">
        {policies.length === 0 && (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t("proxy.rules.replaceDialog.empty")}
          </p>
        )}
        <div className="divide-y rounded-lg border">
          {policies.map((p) => (
            <div key={p.name} className="flex flex-col gap-2.5 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className={cn(
                      "truncate text-sm font-medium",
                      p.kind === "missing" && "text-destructive",
                    )}
                  >
                    {outboundLabel(p.name)}
                  </span>
                  {p.kind === "missing" && (
                    <Badge variant="destructive" className="gap-1">
                      <ShieldAlertIcon />
                      {t("proxy.rules.replaceDialog.missing")}
                    </Badge>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t("proxy.rules.replaceDialog.refs", { count: p.count })}
                  </span>
                </div>
                {nodes.length > 0 && p.kind !== "group" && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      fallbackFor === p.name
                        ? setFallbackFor(null)
                        : startFallback(p.name)
                    }
                  >
                    {t("proxy.rules.replaceDialog.createFallback")}
                  </Button>
                )}
                <OutboundSelect
                  label={p.name}
                  value={p.name}
                  onChange={(to) => handleReplace(p.name, to)}
                  groups={groups}
                  nodes={nodes}
                />
              </div>

              {fallbackFor === p.name && (
                <div className="flex flex-col gap-3 rounded-md bg-muted/40 p-3">
                  <Field>
                    <FieldLabel htmlFor="fb-name">
                      {t("proxy.rules.replaceDialog.fallbackName")}
                    </FieldLabel>
                    <Input
                      id="fb-name"
                      value={groupName}
                      onChange={(e) => setGroupName(e.target.value)}
                    />
                  </Field>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t("proxy.rules.replaceDialog.fallbackNodes")}
                    </span>
                    <div className="flex flex-col gap-1">
                      {pickedNodes.map((n, idx) => (
                        <div
                          key={n}
                          className="flex items-center gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                        >
                          <Badge variant={idx === 0 ? "default" : "secondary"}>
                            {idx === 0
                              ? t("proxy.rules.groups.primary")
                              : t("proxy.rules.groups.backup", { n: idx })}
                          </Badge>
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate font-medium",
                              n === "block" && "text-destructive",
                            )}
                          >
                            {outboundLabel(n)}
                          </span>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={idx === 0}
                            onClick={() => moveNode(idx, -1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={idx === pickedNodes.length - 1}
                            onClick={() => moveNode(idx, 1)}
                          >
                            <ArrowDownIcon />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => toggleNode(n)}
                          >
                            ×
                          </Button>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {(["block", "direct"] as const)
                        .filter((b) => !pickedNodes.includes(b))
                        .map((b) => (
                          <Button
                            key={b}
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => toggleNode(b)}
                            className={cn(
                              b === "block" &&
                                "border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15",
                            )}
                          >
                            + {outboundLabel(b)}
                          </Button>
                        ))}
                      {nodes
                        .filter((n) => !pickedNodes.includes(n))
                        .map((n) => (
                          <Button
                            key={n}
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => toggleNode(n)}
                          >
                            + {n}
                          </Button>
                        ))}
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setFallbackFor(null)}
                    >
                      {t("common.action.cancel")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!groupName.trim() || pickedNodes.length === 0}
                      onClick={createFallbackAndReplace}
                    >
                      {t("proxy.rules.replaceDialog.createAndReplace")}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </ResponsiveDialog>
  );
}
