import { useMemo, useRef, useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { UploadIcon } from "lucide-react";
import { fetchConfig } from "../../api";
import { nameFromUrl, nextConfigName } from "../../lib/configs";
import { formatDoc, parseDoc } from "../../lib/route-doc";
import {
  convertRemoteConfigText,
  looksLikeShadowrocket,
  parseShadowrocket,
} from "../../lib/shadowrocket";
import { useSaveConfig } from "../../queries";
import type { Config } from "../../types";

const URL_RE = /^https?:\/\/\S+$/;
const FORM_ID = "import-config-form";

type Tab = "url" | "file" | "paste";

export function ImportConfigDialog({
  open,
  onOpenChange,
  configs,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  configs: Config[];
  onImported: (config: Config) => void;
}) {
  const save = useSaveConfig();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>("url");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);

  const srPreview = useMemo(() => {
    if (tab === "url" || !rawText.trim()) return null;
    if (parseDoc(rawText).ok) return null;
    if (!looksLikeShadowrocket(rawText)) return null;
    return parseShadowrocket(rawText);
  }, [tab, rawText]);

  const dirty =
    tab === "url" ? URL_RE.test(url.trim()) : Boolean(rawText.trim());

  const reset = () => {
    setName("");
    setUrl("");
    setFileName("");
    setRawText("");
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    if (!name.trim()) {
      setName(file.name.replace(/\.(conf|list|json|txt)$/i, "").slice(0, 40));
    }
    setRawText(await file.text());
  };

  const handleSubmit = async () => {
    if (!dirty) {
      toast.error(t("proxy.rules.importDialog.empty"));
      return;
    }
    setBusy(true);
    try {
      let sourceText = rawText;
      let sourceUrl: string | undefined;
      let fallbackName = nextConfigName(configs);

      if (tab === "url") {
        const cleanUrl = url.trim();
        sourceUrl = cleanUrl;
        fallbackName = nameFromUrl(cleanUrl, configs);
        sourceText = (await fetchConfig(cleanUrl)).text;
      } else if (fileName) {
        fallbackName =
          fileName.replace(/\.(conf|list|json|txt)$/i, "").slice(0, 40) ||
          fallbackName;
      }

      const converted = await convertRemoteConfigText(
        sourceText,
        async (u) => (await fetchConfig(u)).text,
      );

      let finalText = converted.text;
      const parsed = parseDoc(finalText);
      if (parsed.ok) {
        finalText = formatDoc(parsed.doc);
      }

      const effectiveUrl = sourceUrl ?? converted.updateUrl;
      const created = await save.mutateAsync({
        name: name.trim() || fallbackName,
        text: finalText,
        ...(effectiveUrl ? { url: effectiveUrl } : {}),
      });

      if (converted.converted) {
        toast.success(
          t("proxy.rules.shadowrocketConverted", {
            count: converted.converted.count,
          }),
          {
            description:
              converted.converted.skipped > 0
                ? t("proxy.rules.shadowrocketSkipped", {
                    count: converted.converted.skipped,
                  })
                : converted.converted.warnings[0],
          },
        );
      } else {
        toast.success(t("proxy.rules.added", { name: created.name }));
      }
      reset();
      onOpenChange(false);
      onImported(created);
    } catch (e) {
      toast.error(t("proxy.rules.fetchFailed"), {
        description: errorMessage(e),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title={t("proxy.rules.importDialog.title")}
      formId={FORM_ID}
      size="lg"
      pending={busy || save.isPending}
      dirty={dirty}
      submitText={t("proxy.rules.importDialog.submit")}
    >
      <form
        id={FORM_ID}
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <AnimatedSegmentedTabs
          label={t("proxy.rules.importDialog.title")}
          value={tab}
          onValueChange={(next: Tab) => setTab(next)}
          options={[
            { value: "url", label: t("proxy.rules.importDialog.tabUrl") },
            { value: "file", label: t("proxy.rules.importDialog.tabFile") },
            { value: "paste", label: t("proxy.rules.importDialog.tabPaste") },
          ]}
        />

        <Field>
          <FieldLabel htmlFor="import-cfg-name">
            {t("proxy.rules.importDialog.nameLabel")}
          </FieldLabel>
          <Input
            id="import-cfg-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={nextConfigName(configs)}
          />
        </Field>

        {tab === "url" && (
          <Field>
            <FieldLabel htmlFor="import-cfg-url">
              {t("proxy.rules.link")}
            </FieldLabel>
            <Input
              id="import-cfg-url"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t("proxy.rules.importDialog.urlPlaceholder")}
              inputMode="url"
              spellCheck={false}
              autoCapitalize="off"
              className="font-mono text-xs"
            />
          </Field>
        )}

        {tab === "file" && (
          <div className="flex flex-col gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".conf,.list,.json,.txt"
              className="hidden"
              onChange={(e) => void handleFile(e.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              className="justify-start"
              onClick={() => fileRef.current?.click()}
            >
              <UploadIcon data-icon="inline-start" />
              {fileName
                ? t("proxy.rules.importDialog.fileSelected", { name: fileName })
                : t("proxy.rules.importDialog.filePick")}
            </Button>
          </div>
        )}

        {tab === "paste" && (
          <Field>
            <Textarea
              autoFocus
              rows={9}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={t("proxy.rules.importDialog.pastePlaceholder")}
              spellCheck={false}
              autoCapitalize="off"
              className="max-h-64 font-mono text-xs leading-relaxed whitespace-pre"
            />
          </Field>
        )}

        {srPreview && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="secondary">
              {t("proxy.rules.custom.sr.previewCount", {
                count: srPreview.rules.length,
              })}
            </Badge>
            {srPreview.ruleSets.length > 0 && (
              <Badge variant="outline">
                {t("proxy.rules.custom.sr.previewRemote", {
                  count: srPreview.ruleSets.length,
                })}
              </Badge>
            )}
            {srPreview.groups.length > 0 && (
              <Badge variant="outline">
                {t("proxy.rules.sections.groupCount", {
                  count: srPreview.groups.length,
                })}
              </Badge>
            )}
          </div>
        )}
      </form>
    </FormDialog>
  );
}
