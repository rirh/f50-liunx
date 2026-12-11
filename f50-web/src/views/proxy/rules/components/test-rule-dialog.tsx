import { useState } from "react";
import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { SearchIcon } from "lucide-react";
import { groupTypeLabel, type RouteDoc } from "../../lib/route-doc";
import { type RuleTestResult, testRouteDoc } from "../../lib/shadowrocket";
import { outboundLabel } from "../outbound";

const SOURCE_LABEL_KEY = {
  builtin: "proxy.rules.testDialog.sourceBuiltin",
  rule: "proxy.rules.testDialog.sourceRule",
  app: "proxy.rules.testDialog.sourceApp",
  final: "proxy.rules.testDialog.sourceFinal",
} as const;

export function TestRuleDialog({
  open,
  onOpenChange,
  doc,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: RouteDoc;
}) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<RuleTestResult | null>(null);

  const run = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setResult(testRouteDoc(doc, trimmed));
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("proxy.rules.testDialog.title")}
      size="md"
    >
      <div className="flex flex-col gap-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("proxy.rules.testDialog.placeholder")}
            spellCheck={false}
            autoCapitalize="off"
            className="font-mono text-xs"
          />
          <Button type="submit" size="sm" disabled={!query.trim()}>
            <SearchIcon data-icon="inline-start" />
            {t("proxy.rules.testDialog.run")}
          </Button>
        </form>

        {result && (
          <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-xs font-medium">
                {result.target}
              </span>
              <Badge variant={result.matched ? "secondary" : "outline"}>
                {result.rowIndex !== undefined ? `#${result.rowIndex} · ` : ""}
                {t(SOURCE_LABEL_KEY[result.source])}
              </Badge>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {t("proxy.rules.testDialog.matchedRule")}
              </span>
              <span className="truncate font-mono">{result.label}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {t("proxy.rules.testDialog.targetOutbound")}
              </span>
              <span className="font-medium text-primary">
                {outboundLabel(result.outbound)}
              </span>
            </div>
            {result.group && (
              <div className="flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
                <Badge variant="outline">
                  {groupTypeLabel(result.group.type)}
                </Badge>
                {(result.group.nodes ?? []).map((n, i) => (
                  <span
                    key={n}
                    className="rounded bg-background px-1.5 py-0.5 font-mono"
                  >
                    {i + 1}. {outboundLabel(n)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ResponsiveDialog>
  );
}
