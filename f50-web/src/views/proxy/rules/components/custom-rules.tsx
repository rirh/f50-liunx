import type { ClipboardEventHandler } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { CopyIcon } from "lucide-react";
import { CodeEditor } from "./code-editor";
import type { useRulesText } from "../use-rules-text";

export function CustomRules({
  editor,
  count,
  readOnly,
  onPaste,
}: {
  editor: ReturnType<typeof useRulesText>;
  count: number;
  readOnly: boolean;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
}) {
  const { draft, parsed, dirty, setDoc, reset, setDraft } = editor;
  return (
    <CodeEditor
      ariaLabel={t("proxy.rules.yaml")}
      value={draft}
      placeholder={"rules:\n  - domain_suffix: [example.com]\n    outbound: direct\nfinal: proxy"}
      readOnly={readOnly}
      onChange={setDraft}
      onPaste={readOnly ? undefined : onPaste}
      errors={parsed.ok ? [] : [{ line: parsed.line ?? 1, message: parsed.reason }]}
      statusMeta={parsed.ok ? t("proxy.rules.custom.totalCount", { count }) : undefined}
      toolbar={
        <>
          <span className="truncate text-xs text-muted-foreground">
            {parsed.ok ? (
              t("proxy.rules.yaml")
            ) : (
              <span role="alert" className="text-destructive" title={parsed.reason}>
                {t("proxy.rules.custom.lineError", {
                  line: parsed.line ?? 1,
                  message: parsed.reason,
                })}
              </span>
            )}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={async () => {
                try {
                  await copyText(draft);
                  toast.success(t("proxy.rules.editor.copied"));
                } catch (e) {
                  toast.error(errorMessage(e));
                }
              }}
            >
              <CopyIcon data-icon="inline-start" />
              {t("proxy.rules.editor.copy")}
            </Button>
            {!readOnly && (
              <Button
                size="xs"
                variant="ghost"
                disabled={!parsed.ok}
                onClick={() => parsed.ok && setDoc(parsed.doc)}
              >
                {t("proxy.rules.format")}
              </Button>
            )}
            {!readOnly && dirty && (
              <Button size="xs" variant="ghost" onClick={reset}>
                {t("common.action.reset")}
              </Button>
            )}
          </div>
        </>
      }
    />
  );
}
