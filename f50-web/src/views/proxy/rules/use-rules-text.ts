import { useCallback, useMemo, useState } from "react";
import { formatDoc, parseYamlDoc, type RouteDoc } from "../lib/route-doc";

/** YAML is the saved value. Comments and whitespace are edits too. */
export function useRulesText(savedText: string) {
  const [edit, setEdit] = useState<string | null>(null);
  const draft = edit ?? savedText;
  const parsed = useMemo(() => parseYamlDoc(draft), [draft]);
  const markSaved = useCallback((text: string) => {
    setEdit((current) => (current === text ? null : current));
  }, []);

  return {
    draft,
    dirty: draft !== savedText,
    parsed,
    setDraft: (text: string) => setEdit(text === savedText ? null : text),
    setDoc: (doc: RouteDoc) => setEdit(formatDoc(doc, draft)),
    markSaved,
    reset: () => setEdit(null),
  };
}
