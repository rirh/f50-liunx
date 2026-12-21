import { useRef, useState } from "react";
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
import { type ImportMode, RuleImportOptions } from "./rule-import-options";
import { nameFromUrl, nextConfigName } from "../../lib/configs";
import { formatDoc, type RouteDoc } from "../../lib/route-doc";
import { useSaveConfig } from "../../queries";
import type { Config } from "../../types";
import {
  importIntoDoc,
  loadRuleSource,
  type RuleSource,
  URL_RE,
} from "../import-source";

type Tab = "url" | "file" | "paste";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & (
  | { configs: Config[]; onImported: (config: Config) => void }
  | {
      groups: string[];
      nodes: string[];
      initialInput: string;
      whole: boolean;
      current: RouteDoc;
      draft: string;
      onImport: (yaml: string) => void;
    }
);

export function ImportConfigDialog(props: Props) {
  // Remount the form on open so file contents and policies never leak between imports.
  return props.open ? <ImportForm {...props} /> : null;
}

function ImportForm(props: Props) {
  const save = useSaveConfig();
  const fileRef = useRef<HTMLInputElement>(null);
  const initial = "initialInput" in props ? props.initialInput : "";
  const [tab, setTab] = useState<Tab>(
    "configs" in props || URL_RE.test(initial) ? "url" : "paste",
  );
  const [name, setName] = useState("");
  const [url, setUrl] = useState(tab === "url" ? initial : "");
  const [paste, setPaste] = useState(tab === "paste" ? initial : "");
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ImportMode>("append");
  const [outbound, setOutbound] = useState("proxy");
  const [overrideOutbound, setOverrideOutbound] = useState(false);
  const input = tab === "url" ? url : tab === "file" ? file?.text ?? "" : paste;
  const isUrl = URL_RE.test(input.trim());
  const [preview, setPreview] = useState<RuleSource>();

  const title =
    "configs" in props
      ? t("proxy.rules.importDialog.title")
      : props.whole
        ? t("proxy.rules.importDialog.replaceDraft")
        : t("proxy.rules.custom.sr.title");
  const formId = "configs" in props ? "import-config-form" : "import-rules-form";
  const ready = tab === "url" ? isUrl : Boolean(input.trim());
  const fileName =
    tab === "file" && file?.name.replace(/\.(conf|list|json|txt|ya?ml)$/i, "").slice(0, 40);
  const fallbackName =
    "configs" in props
      ? isUrl
        ? nameFromUrl(input.trim(), props.configs)
        : fileName || nextConfigName(props.configs)
      : "";

  const handleFile = async (selected?: File) => {
    if (!selected) return;
    setBusy(true);
    setFile(undefined);
    try {
      const text = await selected.text();
      if (!text.trim()) throw new Error(t("proxy.rules.importDialog.empty"));
      setFile({ name: selected.name, text });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      if (!preview) {
        const source = await loadRuleSource(input, outbound);
        if ("onImport" in props && !props.whole) {
          const doc = importIntoDoc(
            props.current,
            source.doc,
            mode,
            overrideOutbound ? outbound : undefined,
          );
          setPreview({ ...source, doc, yaml: formatDoc(doc, props.draft) });
        } else {
          setPreview(source);
        }
        return;
      }
      // Confirm the exact snapshot on screen. Do not fetch the URL a second time.
      if ("configs" in props) {
        const created = await save
          .mutateAsync({
            name: name.trim() || fallbackName,
            text: preview.yaml,
            url: preview.updateUrl,
          })
          .catch(() => null); // useSaveConfig reports device errors.
        if (!created) return;
        if (created.info?.warnings?.length) {
          toast.warning(t("proxy.rules.savedWarn"), {
            description: created.info.warnings.join(t("proxy.listSep")),
          });
        } else {
          toast.success(t("proxy.rules.added", { name: created.name }));
        }
        props.onImported(created);
      } else {
        props.onImport(preview.yaml);
        toast.success(t("proxy.rules.importDialog.applied"));
      }
      props.onOpenChange(false);
    } catch (e) {
      toast.error(t("proxy.rules.importDialog.failed"), {
        description: errorMessage(e),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={title}
      description={
        "configs" in props
          ? t("proxy.rules.importDialog.hint")
          : props.whole
            ? t("proxy.rules.importDialog.draftHint")
            : t("proxy.rules.importDialog.rulesHint")
      }
      formId={formId}
      size="lg"
      pending={busy}
      dirty={ready}
      submitText={
        preview ? t("proxy.rules.importDialog.submit") : t("proxy.rules.importDialog.convert")
      }
      extra={preview && (
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>
          {t("proxy.rules.importDialog.back")}
        </Button>
      )}
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        {preview && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="secondary">YAML</Badge>
              <span>
                {t("proxy.rules.custom.totalCount", {
                  count: (preview.doc.rules?.length ?? 0) + (preview.doc.apps?.length ?? 0),
                })}
              </span>
              {!!preview.doc.groups?.length && (
                <Badge variant="outline">
                  {t("proxy.rules.sections.groupsShort")} · {preview.doc.groups.length}
                </Badge>
              )}
            </div>
            {preview.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-xs text-amber-700 dark:text-amber-400">
                {preview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
              </ul>
            )}
            <pre className="max-h-[42dvh] overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
              {preview.yaml}
            </pre>
          </div>
        )}
        <fieldset
          disabled={busy || !!preview}
          className={preview ? "hidden" : "flex min-w-0 flex-col gap-3.5"}
        >
          <AnimatedSegmentedTabs
            label={title}
            value={tab}
            onValueChange={(next: Tab) => setTab(next)}
            options={[
              { value: "url", label: t("proxy.rules.importDialog.tabUrl") },
              { value: "paste", label: t("proxy.rules.importDialog.tabPaste") },
              { value: "file", label: t("proxy.rules.importDialog.tabFile") },
            ]}
          />
          {"configs" in props && (
            <Field>
              <FieldLabel htmlFor="import-cfg-name">
                {t("proxy.rules.importDialog.nameLabel")}
              </FieldLabel>
              <Input
                id="import-cfg-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={fallbackName}
              />
            </Field>
          )}

          {tab === "url" && (
            <Field>
              <FieldLabel htmlFor="import-cfg-url">
                {t("proxy.rules.custom.sr.urlLabel")}
              </FieldLabel>
              <Input
                id="import-cfg-url"
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text").trim();
                  if (!text || url || URL_RE.test(text)) return;
                  e.preventDefault();
                  setPaste(text);
                  setTab("paste");
                }}
                placeholder={t("proxy.rules.importDialog.urlPlaceholder")}
                inputMode="url"
                spellCheck={false}
                autoCapitalize="off"
                className="font-mono text-xs"
              />
            </Field>
          )}
          {tab === "file" && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".conf,.list,.json,.txt,.yaml,.yml"
                className="hidden"
                onChange={(e) => {
                  void handleFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => fileRef.current?.click()}
              >
                <UploadIcon data-icon="inline-start" />
                <span className="truncate">
                  {file
                    ? t("proxy.rules.importDialog.fileSelected", { name: file.name })
                    : t("proxy.rules.importDialog.filePick")}
                </span>
              </Button>
            </>
          )}
          {tab === "paste" && (
            <Textarea
              autoFocus
              aria-label={t("proxy.rules.custom.sr.textLabel")}
              rows={8}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={t("proxy.rules.importDialog.pastePlaceholder")}
              spellCheck={false}
              autoCapitalize="off"
              className="max-h-56 font-mono text-xs leading-relaxed whitespace-pre"
            />
          )}

          {"onImport" in props && !props.whole && (
            <RuleImportOptions
              groups={props.groups}
              nodes={props.nodes}
              mode={mode}
              setMode={setMode}
              outbound={outbound}
              setOutbound={setOutbound}
              overrideOutbound={overrideOutbound}
              setOverrideOutbound={setOverrideOutbound}
              applyPreset={(preset) => {
                if (preset.url) {
                  setUrl(preset.url);
                  setTab("url");
                } else if (preset.text) {
                  setPaste(preset.text);
                  setTab("paste");
                }
              }}
            />
          )}
        </fieldset>
      </form>
    </FormDialog>
  );
}
