import { type ReactNode, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  RegexIcon,
  SearchIcon,
  WrapTextIcon,
  XIcon,
} from "lucide-react";

export interface CodeError {
  line: number;
  message: string;
}

const LINE_HEIGHT_PX = 20;
const PAD_TOP_PX = 10;

const MODIFIER_RE =
  /^(?:no-resolve|force-remote-dns|pre-matching|extended-matching|dns-failed|update-interval=\d+)$/i;

const RULE_KEYWORDS = new Set([
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "DOMAIN-REGEX",
  "IP-CIDR",
  "IP-CIDR6",
  "GEOSITE",
  "GEOIP",
  "DST-PORT",
  "NETWORK",
  "PROTOCOL",
  "AND",
  "OR",
  "NOT",
  "MATCH",
  "FINAL",
  "JSON",
]);

function renderJsonLine(line: string, keyPrefix: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const re =
    /("(?:\\.|[^"\\])*")(\s*:)?|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) {
      tokens.push(line.slice(last, m.index));
    }
    if (m[1] !== undefined) {
      if (m[2] !== undefined) {
        tokens.push(
          <span key={`${keyPrefix}-${idx++}`} className="text-sky-600 dark:text-sky-400">
            {m[1]}
          </span>,
        );
        tokens.push(
          <span key={`${keyPrefix}-${idx++}`} className="text-muted-foreground">
            {m[2]}
          </span>,
        );
      } else {
        tokens.push(
          <span
            key={`${keyPrefix}-${idx++}`}
            className="text-emerald-700 dark:text-emerald-400"
          >
            {m[1]}
          </span>,
        );
      }
    } else if (m[3] !== undefined) {
      tokens.push(
        <span
          key={`${keyPrefix}-${idx++}`}
          className="text-indigo-600 dark:text-indigo-400"
        >
          {m[3]}
        </span>,
      );
    } else if (m[4] !== undefined) {
      tokens.push(
        <span
          key={`${keyPrefix}-${idx++}`}
          className="text-amber-600 dark:text-amber-400"
        >
          {m[4]}
        </span>,
      );
    } else if (m[5] !== undefined) {
      tokens.push(
        <span key={`${keyPrefix}-${idx++}`} className="text-muted-foreground">
          {m[5]}
        </span>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < line.length) {
    tokens.push(line.slice(last));
  }
  return tokens;
}

function outboundClass(name: string): string {
  const upper = name.trim().toUpperCase();
  if (upper === "PROXY" || name.trim() === "代理") {
    return "font-medium text-teal-600 dark:text-teal-400";
  }
  if (upper === "DIRECT") {
    return "font-medium text-emerald-600 dark:text-emerald-400";
  }
  if (upper.startsWith("REJECT")) {
    return "font-medium text-rose-600 dark:text-rose-400";
  }
  return "font-medium text-amber-700 dark:text-amber-300";
}

function splitTopSegments(
  line: string,
): { text: string; trailingComma: boolean }[] {
  const parts: { text: string; trailingComma: boolean }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "(") depth++;
    else if (c === ")" && depth > 0) depth--;
    else if (c === "," && depth === 0) {
      parts.push({ text: line.slice(start, i), trailingComma: true });
      start = i + 1;
    }
  }
  parts.push({ text: line.slice(start), trailingComma: false });
  return parts;
}

function renderRulesLine(line: string, keyPrefix: string): ReactNode {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith(";") ||
    trimmed.startsWith("//")
  ) {
    return <span className="text-muted-foreground italic">{line}</span>;
  }
  if (/^\[[^\]]+\]$/.test(trimmed)) {
    return (
      <span className="font-semibold text-violet-600 dark:text-violet-400">
        {line}
      </span>
    );
  }
  const jsonMatch = /^(\s*)(json)(\s*,)(.*)$/i.exec(line);
  if (jsonMatch) {
    const [, lead, kw, comma, rest] = jsonMatch;
    const endBrace = rest.lastIndexOf("}");
    const jsonPart = endBrace >= 0 ? rest.slice(0, endBrace + 1) : rest;
    const tail = endBrace >= 0 ? rest.slice(endBrace + 1) : "";
    const commaTail = tail.indexOf(",");
    return (
      <>
        {lead}
        <span className="font-medium text-sky-600 dark:text-sky-400">{kw}</span>
        <span className="text-muted-foreground">{comma}</span>
        {renderJsonLine(jsonPart, `${keyPrefix}-j`)}
        {commaTail >= 0 ? (
          <>
            <span className="text-muted-foreground">
              {tail.slice(0, commaTail + 1)}
            </span>
            <span className={outboundClass(tail.slice(commaTail + 1))}>
              {tail.slice(commaTail + 1)}
            </span>
          </>
        ) : (
          tail
        )}
      </>
    );
  }

  const segs = splitTopSegments(line);
  const firstTrim = segs[0]?.text.trim().toUpperCase() ?? "";
  const isRule = RULE_KEYWORDS.has(firstTrim);
  if (!isRule) return line;

  const isMatch = firstTrim === "MATCH" || firstTrim === "FINAL";
  let outboundIdx = -1;
  if (isMatch && segs.length >= 2) {
    outboundIdx = 1;
  } else if (segs.length >= 3) {
    for (let i = segs.length - 1; i >= 2; i--) {
      if (!MODIFIER_RE.test(segs[i].text.trim())) {
        outboundIdx = i;
        break;
      }
    }
  }

  return segs.map((seg, i) => {
    const mod = i >= 2 && MODIFIER_RE.test(seg.text.trim());
    let cls = "";
    if (i === 0) cls = "font-medium text-sky-600 dark:text-sky-400";
    else if (mod) cls = "text-muted-foreground italic";
    else if (i === outboundIdx) cls = outboundClass(seg.text);
    return (
      <span key={`${keyPrefix}-s${i}`}>
        {cls ? <span className={cls}>{seg.text}</span> : seg.text}
        {seg.trailingComma && <span className="text-muted-foreground">,</span>}
      </span>
    );
  });
}

function cursorFromOffset(
  text: string,
  offset: number,
): { line: number; col: number } {
  const slice = text.slice(0, Math.max(0, offset));
  const lines = slice.split("\n");
  return {
    line: lines.length,
    col: (lines.at(-1)?.length ?? 0) + 1,
  };
}

/**
 * Lightweight VS Code-styled code editor for routing rules and JSON documents:
 * line-number gutter, active-line highlight, syntax highlighting, error markers,
 * Cmd/Ctrl+F find-with-regex bar, Tab indentation, and bottom status bar.
 */
export function CodeEditor({
  value,
  onChange,
  language,
  readOnly = false,
  placeholder,
  ariaLabel,
  errors = [],
  statusMeta,
  toolbar,
}: {
  value: string;
  onChange: (value: string) => void;
  language: "rules" | "json";
  readOnly?: boolean;
  placeholder?: string;
  ariaLabel: string;
  errors?: CodeError[];
  statusMeta?: string;
  toolbar?: ReactNode;
}) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);

  const [wrap, setWrap] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [scrollTop, setScrollTop] = useState(0);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findRegex, setFindRegex] = useState(false);
  const [findIndex, setFindIndex] = useState(0);

  const lines = useMemo(() => value.split("\n"), [value]);
  const errorMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const e of errors) {
      if (!map.has(e.line)) map.set(e.line, e.message);
    }
    return map;
  }, [errors]);

  const findMatches = useMemo(() => {
    if (!findOpen || !findQuery) return [];
    const results: { start: number; end: number }[] = [];
    try {
      const rx = findRegex
        ? new RegExp(findQuery, "gi")
        : new RegExp(findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      let m: RegExpExecArray | null;
      while ((m = rx.exec(value)) !== null) {
        if (m[0].length === 0) {
          rx.lastIndex++;
          continue;
        }
        results.push({ start: m.index, end: m.index + m[0].length });
        if (results.length >= 500) break;
      }
    } catch {
      return [];
    }
    return results;
  }, [findOpen, findQuery, findRegex, value]);

  const safeFindIdx =
    findMatches.length > 0 ? findIndex % findMatches.length : 0;

  const syncScroll = () => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
    setScrollTop(ta.scrollTop);
  };

  const updateCursor = () => {
    const ta = taRef.current;
    if (!ta) return;
    setCursor(cursorFromOffset(ta.value, ta.selectionStart ?? 0));
  };

  const revealMatch = (match: { start: number; end: number }) => {
    const ta = taRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(match.start, match.end);
    const pos = cursorFromOffset(value, match.start);
    setCursor(pos);
    const targetTop = Math.max(0, (pos.line - 4) * LINE_HEIGHT_PX);
    ta.scrollTop = targetTop;
    syncScroll();
  };

  const jumpToLine = (line: number) => {
    const ta = taRef.current;
    if (!ta) return;
    let offset = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length - 1); i++) {
      offset += lines[i].length + 1;
    }
    ta.focus();
    ta.setSelectionRange(offset, offset);
    setCursor({ line, col: 1 });
    ta.scrollTop = Math.max(0, (line - 4) * LINE_HEIGHT_PX);
    syncScroll();
  };

  const stepFind = (delta: 1 | -1) => {
    if (findMatches.length === 0) return;
    const next =
      (safeFindIdx + delta + findMatches.length) % findMatches.length;
    setFindIndex(next);
    revealMatch(findMatches[next]);
  };

  const openFind = () => {
    setFindOpen(true);
    requestAnimationFrame(() => findRef.current?.focus());
  };

  const handleTextareaKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openFind();
      return;
    }
    if (e.key === "Escape" && findOpen) {
      e.preventDefault();
      setFindOpen(false);
      return;
    }
    if (e.key === "Tab" && !readOnly) {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        if (value.slice(lineStart, lineStart + 2) === "  ") {
          const next = value.slice(0, lineStart) + value.slice(lineStart + 2);
          onChange(next);
          requestAnimationFrame(() => {
            ta.setSelectionRange(
              Math.max(lineStart, start - 2),
              Math.max(lineStart, end - 2),
            );
            updateCursor();
          });
        }
        return;
      }
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        ta.setSelectionRange(start + 2, start + 2);
        updateCursor();
      });
    }
  };

  const highlightedLines = useMemo(
    () =>
      lines.map((line, i) => {
        const lineNo = i + 1;
        const hasErr = errorMap.has(lineNo);
        const content =
          language === "json"
            ? renderJsonLine(line, `l${i}`)
            : renderRulesLine(line, `l${i}`);
        return (
          <div
            key={i}
            className={cn(
              "min-h-5",
              hasErr && "bg-destructive/12",
            )}
          >
            {content || "\u00a0"}
          </div>
        );
      }),
    [errorMap, language, lines],
  );

  const gutterWidth = lines.length >= 1000 ? "w-13" : "w-11";
  const activeTop =
    (cursor.line - 1) * LINE_HEIGHT_PX + PAD_TOP_PX - scrollTop;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          openFind();
        }
      }}
    >
      {/* Top Toolbar */}
      {toolbar && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 text-xs">
          {toolbar}
          <Button
            type="button"
            size="icon-xs"
            variant={findOpen ? "secondary" : "ghost"}
            aria-label={t("proxy.rules.editor.find")}
            title={`${t("proxy.rules.editor.find")} (⌘F)`}
            onClick={() => (findOpen ? setFindOpen(false) : openFind())}
          >
            <SearchIcon />
          </Button>
        </div>
      )}

      {/* Main Code Surface */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Floating VS Code Find Bar */}
        {findOpen && (
          <div className="absolute top-1.5 right-3 z-20 flex items-center gap-1 rounded-lg border border-border bg-popover/95 p-1 shadow-md backdrop-blur-sm">
            <Input
              ref={findRef}
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setFindIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepFind(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setFindOpen(false);
                  taRef.current?.focus();
                }
              }}
              placeholder={t("proxy.rules.editor.find")}
              spellCheck={false}
              autoCapitalize="off"
              className="h-6 w-44 font-mono text-xs"
            />
            <Button
              type="button"
              size="icon-xs"
              variant={findRegex ? "secondary" : "ghost"}
              aria-label={t("proxy.rules.editor.findRegex")}
              title={t("proxy.rules.editor.findRegex")}
              onClick={() => {
                setFindRegex((v) => !v);
                setFindIndex(0);
              }}
              className="size-6"
            >
              <RegexIcon />
            </Button>
            <span className="min-w-12 text-center font-mono text-[11px] text-muted-foreground tabular-nums">
              {!findQuery
                ? ""
                : findMatches.length > 0
                  ? `${safeFindIdx + 1}/${findMatches.length}`
                  : t("proxy.rules.editor.noMatch")}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={findMatches.length === 0}
              onClick={() => stepFind(-1)}
              className="size-6"
            >
              <ArrowUpIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={findMatches.length === 0}
              onClick={() => stepFind(1)}
              className="size-6"
            >
              <ArrowDownIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("common.action.close")}
              onClick={() => {
                setFindOpen(false);
                taRef.current?.focus();
              }}
              className="size-6"
            >
              <XIcon />
            </Button>
          </div>
        )}

        {/* Line-Number Gutter (shown cleanly when line-height aligns 1:1) */}
        {!wrap && (
          <div
            ref={gutterRef}
            aria-hidden="true"
            className={cn(
              "shrink-0 overflow-hidden border-r border-border/60 bg-muted/20 py-2.5 pr-2 pl-1.5 text-right font-mono text-xs leading-5 select-none",
              gutterWidth,
            )}
          >
            {lines.map((_, i) => {
              const lineNo = i + 1;
              const isCur = lineNo === cursor.line;
              const errMsg = errorMap.get(lineNo);
              return (
                <div
                  key={lineNo}
                  title={errMsg}
                  className={cn(
                    "flex h-5 items-center justify-end gap-1 tabular-nums",
                    errMsg
                      ? "font-medium text-destructive"
                      : isCur
                        ? "font-medium text-foreground"
                        : "text-muted-foreground/55",
                  )}
                >
                  {errMsg && (
                    <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
                  )}
                  <span>{lineNo}</span>
                </div>
              );
            })}
          </div>
        )}

        {/* Synchronized Highlight Underlay + Caret Textarea */}
        <div className="relative min-w-0 flex-1 overflow-hidden">
          {!wrap && activeTop >= 0 && (
            <div
              aria-hidden="true"
              style={{ top: `${activeTop}px`, height: `${LINE_HEIGHT_PX}px` }}
              className="pointer-events-none absolute right-0 left-0 bg-muted/40"
            />
          )}

          <pre
            ref={preRef}
            aria-hidden="true"
            style={{ tabSize: 2 }}
            className={cn(
              "pointer-events-none absolute inset-0 m-0 overflow-hidden p-2.5 font-mono text-xs leading-5",
              wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre",
            )}
          >
            {highlightedLines}
            {value.endsWith("\n") && "\n"}
          </pre>

          <textarea
            ref={taRef}
            aria-label={ariaLabel}
            value={value}
            readOnly={readOnly}
            placeholder={placeholder}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            style={{ tabSize: 2 }}
            onChange={(e) => {
              if (readOnly) return;
              onChange(e.target.value);
              const ta = e.currentTarget;
              requestAnimationFrame(() => {
                setCursor(
                  cursorFromOffset(ta.value, ta.selectionStart ?? 0),
                );
              });
            }}
            onScroll={syncScroll}
            onClick={updateCursor}
            onKeyUp={updateCursor}
            onSelect={updateCursor}
            onKeyDown={handleTextareaKeyDown}
            className={cn(
              "relative z-10 h-full w-full resize-none border-0 bg-transparent p-2.5 font-mono text-xs leading-5 text-transparent caret-foreground outline-none placeholder:text-muted-foreground/60 selection:bg-primary/25",
              wrap
                ? "overflow-x-hidden overflow-y-auto break-all whitespace-pre-wrap"
                : "overflow-auto whitespace-pre",
            )}
          />
        </div>
      </div>

      {/* VS Code Bottom Status Bar */}
      <div className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border/70 bg-muted/30 px-3 font-mono text-[11px] text-muted-foreground">
        <div className="flex min-w-0 items-center gap-3">
          {errors.length > 0 ? (
            <button
              type="button"
              onClick={() => jumpToLine(errors[0].line)}
              title={errors[0].message}
              className="flex min-w-0 items-center gap-1 text-destructive hover:underline"
            >
              <AlertCircleIcon className="size-3 shrink-0" />
              <span className="shrink-0">
                {t("proxy.rules.editor.errors", { count: errors.length })}
              </span>
              <span className="hidden truncate opacity-85 sm:inline">
                · L{errors[0].line}: {errors[0].message}
              </span>
            </button>
          ) : (
            <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2Icon className="size-3 shrink-0" />
              <span>{t("proxy.rules.editor.valid")}</span>
            </span>
          )}
          {statusMeta && (
            <span className="hidden shrink-0 tabular-nums sm:inline">
              · {statusMeta}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 tabular-nums">
          <span>
            Ln {cursor.line}, Col {cursor.col}
          </span>
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={cn(
              "inline-flex items-center gap-1 rounded px-1 hover:bg-muted hover:text-foreground",
              wrap && "text-primary",
            )}
          >
            <WrapTextIcon className="size-3" />
            <span>{t("proxy.rules.editor.wrap")}</span>
          </button>
          <span className="hidden sm:inline">2 Spaces</span>
          <span className="hidden sm:inline">UTF-8</span>
          <span className="uppercase">
            {language === "json" ? "JSON" : "Rules"}
          </span>
        </div>
      </div>
    </div>
  );
}
