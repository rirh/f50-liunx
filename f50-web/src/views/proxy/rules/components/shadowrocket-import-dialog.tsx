import { useMemo, useRef, useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { PendingButton } from "@/components/f50/pending-button";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { DownloadIcon, SparklesIcon, UploadIcon } from "lucide-react";
import { OutboundSelect } from "./outbound-select";
import { fetchConfig } from "../../api";
import type { RuleJSON } from "../../lib/rules-text";
import {
  CLAUDE_SHADOWROCKET_LIST,
  importShadowrocketWithRemote,
  parseShadowrocket,
  SHADOWROCKET_PRESETS,
  type ShadowrocketPreset,
} from "../../lib/shadowrocket";

const URL_RE = /^https?:\/\/\S+$/;
const FORM_ID = "shadowrocket-import-form";

const PRESET_LABEL_KEY = {
  "claude-full": "proxy.rules.custom.sr.presetClaudeFull",
  "claude-bm7": "proxy.rules.custom.sr.presetClaudeBm7",
  "openai-bm7": "proxy.rules.custom.sr.presetOpenaiBm7",
  "gemini-bm7": "proxy.rules.custom.sr.presetGeminiBm7",
} as const;

export function ShadowrocketImportDialog({
  open,
  onOpenChange,
  groups,
  nodes,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: string[];
  nodes: string[];
  onImport: (rules: RuleJSON[], mode: "append" | "replace") => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(CLAUDE_SHADOWROCKET_LIST);
  const [url, setUrl] = useState("");
  const [fetching, setFetching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [outbound, setOutbound] = useState("proxy");
  const [overrideOutbound, setOverrideOutbound] = useState(true);
  const [mode, setMode] = useState<"append" | "replace">("append");

  const preview = useMemo(
    () =>
      parseShadowrocket(text, {
        defaultOutbound: outbound,
        overrideOutbound,
      }),
    [text, outbound, overrideOutbound],
  );

  const fetchFromUrl = async (targetUrl: string) => {
    const clean = targetUrl.trim();
    if (!URL_RE.test(clean)) return;
    setFetching(true);
    try {
      const res = await fetchConfig(clean);
      setText(res.text);
      toast.success(t("proxy.rules.fetched"));
    } catch (e) {
      toast.error(t("proxy.rules.fetchFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setFetching(false);
    }
  };

  const applyPreset = (preset: ShadowrocketPreset) => {
    if (preset.text !== undefined) {
      setText(preset.text);
      setUrl("");
      return;
    }
    if (preset.url) {
      setUrl(preset.url);
      void fetchFromUrl(preset.url);
    }
  };

  const handleImport = async () => {
    if (!text.trim()) return;
    setImporting(true);
    try {
      const result = preview.ruleSets.length
        ? await importShadowrocketWithRemote(
            text,
            async (u) => (await fetchConfig(u)).text,
            { defaultOutbound: outbound, overrideOutbound },
          )
        : preview;

      if (!result.rules.length) {
        toast.error(t("proxy.rules.custom.sr.noRulesFound"));
        return;
      }
      onImport(result.rules, mode);
      const warnings =
        "warnings" in result && Array.isArray(result.warnings)
          ? (result.warnings as string[])
          : [];
      toast.success(
        t("proxy.rules.custom.sr.imported", { count: result.rules.length }),
        {
          description: warnings[0],
        },
      );
      onOpenChange(false);
    } catch (e) {
      toast.error(t("proxy.rules.fetchFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setImporting(false);
    }
  };

  const canImport =
    Boolean(text.trim()) &&
    (preview.rules.length > 0 || preview.ruleSets.length > 0);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("proxy.rules.custom.sr.title")}
      formId={FORM_ID}
      size="lg"
      pending={importing}
      dirty={canImport}
      submitText={t("proxy.rules.custom.sr.importBtn")}
    >
      <form
        id={FORM_ID}
        className="flex max-h-[68vh] flex-col gap-3.5 overflow-y-auto pr-1"
        onSubmit={(e) => {
          e.preventDefault();
          void handleImport();
        }}
      >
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
                disabled={fetching || importing}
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

        <Field>
          <FieldLabel>{t("proxy.rules.custom.sr.urlLabel")}</FieldLabel>
          <div className="flex gap-2">
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t("proxy.rules.custom.sr.urlPlaceholder")}
              inputMode="url"
              spellCheck={false}
              autoCapitalize="off"
              className="font-mono text-xs"
            />
            <PendingButton
              type="button"
              size="sm"
              variant="outline"
              pending={fetching}
              disabled={!URL_RE.test(url.trim()) || importing}
              onClick={() => void fetchFromUrl(url)}
            >
              <DownloadIcon data-icon="inline-start" />
              {t("proxy.rules.custom.sr.fetchBtn")}
            </PendingButton>
            <input
              ref={fileRef}
              type="file"
              accept=".conf,.list,.txt"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) setText(await file.text());
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={importing}
              onClick={() => fileRef.current?.click()}
            >
              <UploadIcon data-icon="inline-start" />
              {t("proxy.rules.custom.sr.fileBtn")}
            </Button>
          </div>
        </Field>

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
              onValueChange={(next: "append" | "replace") => setMode(next)}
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

        <Field>
          <FieldLabel>{t("proxy.rules.custom.sr.textLabel")}</FieldLabel>
          <Textarea
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("proxy.rules.custom.sr.textPlaceholder")}
            spellCheck={false}
            autoCapitalize="off"
            className="max-h-56 font-mono text-xs leading-relaxed whitespace-pre"
          />
        </Field>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="secondary">
            {t("proxy.rules.custom.sr.previewCount", {
              count: preview.rules.length,
            })}
          </Badge>
          {preview.ruleSets.length > 0 && (
            <Badge variant="outline">
              {t("proxy.rules.custom.sr.previewRemote", {
                count: preview.ruleSets.length,
              })}
            </Badge>
          )}
          {preview.skipped.length > 0 && (
            <span className="text-muted-foreground">
              {t("proxy.rules.custom.sr.previewSkipped", {
                count: preview.skipped.length,
              })}
            </span>
          )}
        </div>
      </form>
    </FormDialog>
  );
}
