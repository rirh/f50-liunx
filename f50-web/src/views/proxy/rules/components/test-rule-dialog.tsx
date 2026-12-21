import { useState } from "react";
import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { SearchIcon } from "lucide-react";
import { explainRules } from "../../api";
import { groupTypeLabel } from "../../lib/route-doc";
import type { RuleExplanation } from "../../types";
import { outboundLabel } from "../outbound";

const SOURCE_LABEL_KEY = {
  builtin: "proxy.rules.testDialog.sourceBuiltin",
  rule: "proxy.rules.testDialog.sourceRule",
  app: "proxy.rules.testDialog.sourceApp",
  final: "proxy.rules.testDialog.sourceFinal",
} as const;

export function TestRuleDialog({
  onOpenChange,
  configId,
  text,
}: {
  onOpenChange: (open: boolean) => void;
  configId: string;
  text: string;
}) {
  const [query, setQuery] = useState("");
  const [agent, setAgent] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<RuleExplanation>();
  const [error, setError] = useState("");
  const usesAgent = text.includes("user_agent");

  const reset = () => {
    setResult(undefined);
    setError("");
  };

  const run = async () => {
    if (!query.trim() || pending) return;
    reset();
    setPending(true);
    try {
      const data = await explainRules({
        id: configId,
        text,
        target: query.trim(),
        ...(usesAgent && agent.trim() ? { user_agent: agent.trim() } : {}),
      });
      setResult(data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <ResponsiveDialog
      open
      onOpenChange={onOpenChange}
      title={t("proxy.rules.testDialog.title")}
      description={t("proxy.rules.testDialog.hint")}
      size="md"
    >
      <div className="flex flex-col gap-4">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <div className="flex gap-2">
            <Input
              autoFocus
              disabled={pending}
              maxLength={2048}
              value={query}
              onChange={(e) => {
                reset();
                setQuery(e.target.value);
              }}
              aria-label={t("proxy.rules.testDialog.placeholder")}
              placeholder={t("proxy.rules.testDialog.placeholder")}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="font-mono text-xs"
            />
            <PendingButton type="submit" size="sm" pending={pending} disabled={!query.trim()}>
              <SearchIcon data-icon="inline-start" />
              {t("proxy.rules.testDialog.run")}
            </PendingButton>
          </div>
          {usesAgent && (
            <Field>
              <FieldLabel htmlFor="rule-user-agent">
                {t("proxy.rules.testDialog.userAgent")}
              </FieldLabel>
              <Input
                id="rule-user-agent"
                disabled={pending}
                value={agent}
                maxLength={4096}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Line/14.0"
                className="font-mono text-xs"
                onChange={(e) => {
                  reset();
                  setAgent(e.target.value);
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t("proxy.rules.testDialog.userAgentHint")}
              </p>
            </Field>
          )}
        </form>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

        {result && (
          <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-xs font-medium">
                {result.target}
              </span>
              <Badge variant={result.source === "final" ? "outline" : "secondary"}>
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
            {(result.needs_dns || !!result.warnings?.length) && (
              <ul className="max-h-36 list-disc space-y-1 overflow-auto pl-4 text-xs text-amber-700 dark:text-amber-400">
                {result.needs_dns && <li>{t("proxy.rules.testDialog.needsDns")}</li>}
                {result.warnings?.map((warning, i) => <li key={i}>{warning}</li>)}
              </ul>
            )}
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
