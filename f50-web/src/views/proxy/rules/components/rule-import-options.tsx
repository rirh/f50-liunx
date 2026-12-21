import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { t } from "@/i18n";
import { SparklesIcon } from "lucide-react";
import { OutboundSelect } from "./outbound-select";
import { SHADOWROCKET_PRESETS, type ShadowrocketPreset } from "../../lib/shadowrocket";

const PRESET_LABEL_KEY = {
  "claude-full": "proxy.rules.custom.sr.presetClaudeFull",
  "claude-bm7": "proxy.rules.custom.sr.presetClaudeBm7",
  "openai-bm7": "proxy.rules.custom.sr.presetOpenaiBm7",
  "gemini-bm7": "proxy.rules.custom.sr.presetGeminiBm7",
} as const;

export type ImportMode = "append" | "replace";

export function RuleImportOptions({
  groups,
  nodes,
  mode,
  setMode,
  outbound,
  setOutbound,
  overrideOutbound,
  setOverrideOutbound,
  applyPreset,
}: {
  groups: string[];
  nodes: string[];
  mode: ImportMode;
  setMode: (value: ImportMode) => void;
  outbound: string;
  setOutbound: (value: string) => void;
  overrideOutbound: boolean;
  setOverrideOutbound: (value: boolean) => void;
  applyPreset: (preset: ShadowrocketPreset) => void;
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel>{t("proxy.rules.custom.sr.outboundLabel")}</FieldLabel>
          <OutboundSelect
            label={t("proxy.rules.custom.sr.outboundLabel")}
            value={outbound}
            onChange={setOutbound}
            groups={groups}
            nodes={nodes}
          />
        </Field>
        <Field>
          <FieldLabel>{t("proxy.rules.custom.sr.modeLabel")}</FieldLabel>
          <AnimatedSegmentedTabs
            label={t("proxy.rules.custom.sr.modeLabel")}
            value={mode}
            onValueChange={setMode}
            options={[
              {
                value: "append",
                label: t("proxy.rules.custom.sr.modeAppend"),
              },
              {
                value: "replace",
                label: t("proxy.rules.custom.sr.modeReplace"),
              },
            ]}
            triggerClassName="px-2"
          />
        </Field>
      </div>

      <div className="flex items-center gap-2">
        <Checkbox
          id="sr-override-outbound"
          checked={overrideOutbound}
          onCheckedChange={(v) => setOverrideOutbound(v === true)}
        />
        <label
          htmlFor="sr-override-outbound"
          className="cursor-pointer text-xs text-muted-foreground"
        >
          {t("proxy.rules.custom.sr.overrideLabel")}
        </label>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t("proxy.rules.custom.sr.presets")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {SHADOWROCKET_PRESETS.map((p) => (
            <Button
              key={p.id}
              type="button"
              size="xs"
              variant={p.id === "claude-full" ? "secondary" : "outline"}
              onClick={() => applyPreset(p)}
            >
              {p.id === "claude-full" && (
                <SparklesIcon data-icon="inline-start" />
              )}
              {t(PRESET_LABEL_KEY[p.id as keyof typeof PRESET_LABEL_KEY])}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}
