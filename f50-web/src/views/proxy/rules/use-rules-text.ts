/**
 * 自定义规则: the document's rules[] (plus optional MATCH final) as Clash-style lines (`lib/rules-text`)
 * or JSON array lines. Typing keeps the text as typed; external changes refresh it cleanly.
 */
import { useState } from "react";
import { t } from "@/i18n";
import {
  format as formatText,
  parse as parseText,
  type TextError,
} from "../lib/rules-text";

export type RulesMode = "text" | "json";

const MODE_KEY = "f50.proxy.rules.mode";

/** One rule per line, so a short list reads like a list. */
export const formatRules = (rules: unknown[]) =>
  rules.length
    ? `[\n${rules.map((r) => `  ${JSON.stringify(r)}`).join(",\n")}\n]`
    : "";

/** The rules array, or why the text isn't one. */
export function parseRules(text: string): unknown[] | string {
  if (!text.trim()) return [];
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return t("proxy.rules.custom.notArray");
    if (value.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
      return t("proxy.rules.custom.notObject");
    return value;
  } catch (e) {
    return t("proxy.doc.syntax", { message: (e as Error).message });
  }
}

const asRule = (rule: unknown) => ({
  rule: rule as Record<string, unknown>,
  enabled: true,
});

export const FORMATS: Record<
  RulesMode,
  (rules: unknown[], final?: string) => string
> = {
  json: formatRules,
  text: (rules, final) => formatText(rules.map(asRule), final),
};

export const PARSERS: Record<RulesMode, (text: string) => unknown[] | string> =
  {
    json: parseRules,
    text: (text) => {
      const { rules, errors } = parseText(text, { allowFinal: true });
      if (errors.length)
        return errors
          .map((e) =>
            t("proxy.rules.custom.lineError", {
              line: e.line,
              message: e.message,
            }),
          )
          .join(t("proxy.listSep"));
      return rules.map((r) => r.rule);
    },
  };

function parseWithFinal(
  mode: RulesMode,
  text: string,
): { rules: unknown[]; final?: string } | { errors: TextError[] } {
  if (mode === "json") {
    const parsed = parseRules(text);
    return typeof parsed === "string"
      ? { errors: [{ line: 1, message: parsed }] }
      : { rules: parsed };
  }
  const { rules, final, errors } = parseText(text, { allowFinal: true });
  if (errors.length) return { errors };
  return { rules: rules.map((r) => r.rule), final };
}

function storedMode(): RulesMode {
  try {
    return localStorage.getItem(MODE_KEY) === "json" ? "json" : "text";
  } catch {
    return "text";
  }
}

/**
 * The editor's text over the document's rules and final outbound.
 */
export function useRulesText(
  rules: unknown[],
  final: string | undefined,
  onChange: (rules: unknown[], final?: string) => void,
) {
  const [mode, setModeState] = useState<RulesMode>(storedMode);
  const base = JSON.stringify({ rules, final });
  const [draft, setDraft] = useState<{
    base: string;
    mode: RulesMode;
    text: string;
  } | null>(null);
  const text =
    draft?.base === base && draft.mode === mode
      ? draft.text
      : FORMATS[mode](rules, final);
  const parsed = parseWithFinal(mode, text);
  const errors = "errors" in parsed ? parsed.errors : [];
  const error =
    errors.length > 0
      ? errors
          .map((e) =>
            t("proxy.rules.custom.lineError", {
              line: e.line,
              message: e.message,
            }),
          )
          .join(t("proxy.listSep"))
      : null;

  return {
    mode,
    text,
    error,
    errors,
    /** Switching starts the text over from the document, so it needs no errors. */
    setMode: (next: RulesMode) => {
      if (errors.length > 0) return false;
      try {
        localStorage.setItem(MODE_KEY, next);
      } catch {
        // not stored: the choice lasts for this page
      }
      setModeState(next);
      return true;
    },
    setText: (next: string) => {
      const value = parseWithFinal(mode, next);
      if ("errors" in value) {
        setDraft({ base, mode, text: next });
        return;
      }
      const nextFinal = value.final ?? final;
      setDraft({
        base: JSON.stringify({ rules: value.rules, final: nextFinal }),
        mode,
        text: next,
      });
      onChange(value.rules, value.final);
    },
  };
}

export type RulesText = ReturnType<typeof useRulesText>;
