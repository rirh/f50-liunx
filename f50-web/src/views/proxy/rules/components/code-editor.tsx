import {
  type ClipboardEventHandler,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
const ROW_BATCH = 64;

function outboundClass(name: string): string {
  const upper = name.trim().toUpperCase();
  if (upper === "PROXY" || name.trim() === "代理") {
    return "font-medium text-teal-600 dark:text-teal-400";
  }
  if (upper === "DIRECT") {
    return "font-medium text-emerald-600 dark:text-emerald-400";
  }
  if (upper === "BLOCK" || upper.startsWith("REJECT")) {
    return "font-medium text-rose-600 dark:text-rose-400";
  }
  return "font-medium text-amber-700 dark:text-amber-300";
}

/** Block-style route YAML. Keep quoted hashes and URL fragments in the value. */
function yamlParts(line: string) {
  const prefix = /^( *)(- +)?(?:([\w.-]+):(?=\s|$))?/.exec(line)!;
  const [, indent, dash = "", key] = prefix;
  const rest = line.slice(prefix[0].length);
  let end = rest.length;
  if (rest.includes("#")) {
    const tokens = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|(?:^|\s)(#.*)/g;
    for (const match of rest.matchAll(tokens)) {
      if (match[1]) {
        end = match.index;
        break;
      }
    }
  }
  return {
    indent,
    dash,
    key,
    value: rest.slice(0, end),
    comment: rest.slice(end),
  };
}

function renderYamlLine(line: string): ReactNode {
  const { indent, dash, key, value, comment } = yamlParts(line);
  const scalar = value.trim();
  let color = "text-emerald-700 dark:text-emerald-400";
  if (/^(?:true|false|null|~)$/i.test(scalar))
    color = "text-amber-600 dark:text-amber-400";
  else if (/^[-+]?\d+(?:\.\d+)?$/.test(scalar))
    color = "text-indigo-600 dark:text-indigo-400";
  else if (key === "outbound" || key === "final")
    color = outboundClass(scalar);
  return (
    <>
      {indent}
      {dash && <span className="text-muted-foreground">{dash}</span>}
      {key && <span className="text-sky-600 dark:text-sky-400">{key}:</span>}
      {value && <span className={color}>{value}</span>}
      {comment && <span className="text-muted-foreground italic">{comment}</span>}
    </>
  );
}

function yamlNextIndent(line: string): string {
  const { indent, dash, key, value } = yamlParts(line);
  if (!key) return value.trim() === "-" ? indent + "  " : indent;
  // Continue a mapping under "- key" and indent once more for a nested value.
  return indent + " ".repeat(dash.length) + (value.trim() ? "" : "  ");
}

function cursorFromOffset(
  text: string,
  offset: number,
): { line: number; col: number } {
  let line = 1;
  let start = 0;
  while (start < offset) {
    const next = text.indexOf("\n", start);
    if (next === -1 || next >= offset) break;
    line++;
    start = next + 1;
  }
  return { line, col: offset - start + 1 };
}

/**
 * YAML editor for routing documents:
 * line-number gutter, active-line highlight, syntax highlighting, error markers,
 * Cmd/Ctrl+F find-with-regex bar, Tab indentation, and bottom status bar.
 */
export function CodeEditor({
  value,
  onChange,
  onPaste,
  readOnly = false,
  placeholder,
  ariaLabel,
  errors = [],
  statusMeta,
  toolbar,
}: {
  value: string;
  onChange: (value: string) => void;
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>;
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
  const [height, setHeight] = useState(0);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findRegex, setFindRegex] = useState(false);
  const [findIndex, setFindIndex] = useState(0);

  const lines = useMemo(() => value.split("\n"), [value]);
  // Only unwrapped rows have a fixed height. Keep a batch on either side
  // so scrolling a large ruleset doesn't rebuild all the highlighted spans.
  const batch = Math.floor(Math.max(0, scrollTop) / (ROW_BATCH * LINE_HEIGHT_PX));
  const first = wrap ? 0 : Math.max(0, (batch - 1) * ROW_BATCH);
  const last = wrap
    ? lines.length
    : Math.min(
        lines.length,
        (batch + 2) * ROW_BATCH + Math.ceil(height / LINE_HEIGHT_PX),
      );
  const visible = useMemo(() => lines.slice(first, last), [first, last, lines]);
  const above = <div style={{ height: first * LINE_HEIGHT_PX }} />;
  const below = (
    <div style={{ height: (lines.length - last) * LINE_HEIGHT_PX }} />
  );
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

  const syncScroll = useCallback(() => {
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
  }, []);

  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const observer = new ResizeObserver(() => setHeight(ta.clientHeight));
    observer.observe(ta);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(syncScroll, [syncScroll, visible, wrap]);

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
    if (readOnly || e.nativeEvent.isComposing) return;
    if (e.key !== "Tab" && e.key !== "Enter") return;

    const ta = e.currentTarget;
    const { selectionStart: start, selectionEnd: end } = ta;
    const lineStart = value.slice(0, start).lastIndexOf("\n") + 1;
    const edit = (next: string, from: number, to = from) => {
      e.preventDefault();
      onChange(next);
      requestAnimationFrame(() => {
        ta.setSelectionRange(from, to);
        updateCursor();
      });
    };
    if (e.key === "Enter") {
      const indent = yamlNextIndent(value.slice(lineStart, start));
      if (!indent) return;
      const next = value.slice(0, start) + "\n" + indent;
      edit(next + value.slice(end), next.length);
    } else if (e.shiftKey || start !== end) {
      // Indent all selected rows without replacing the selection with spaces.
      const lastChar = end > start && value[end - 1] === "\n" ? end - 1 : end;
      const newline = value.indexOf("\n", lastChar);
      const blockEnd = newline === -1 ? value.length : newline;
      const block = value.slice(lineStart, blockEnd);
      const next = e.shiftKey
        ? block.replace(/^ {1,2}/gm, "")
        : block.replace(/^/gm, "  ");
      const delta = e.shiftKey ? -(/^ {1,2}/.exec(block)?.[0].length ?? 0) : 2;
      edit(
        value.slice(0, lineStart) + next + value.slice(blockEnd),
        Math.max(lineStart, start + delta),
        Math.max(lineStart, end + next.length - block.length),
      );
    } else {
      edit(value.slice(0, start) + "  " + value.slice(end), start + 2);
    }
  };

  const highlightedLines = useMemo(
    () =>
      visible.map((line, index) => {
        const i = first + index;
        const lineNo = i + 1;
        const hasErr = errorMap.has(lineNo);
        return (
          <div
            key={i}
            className={cn(
              "min-h-5",
              hasErr && "bg-destructive/12",
            )}
          >
            {line ? renderYamlLine(line) : "\u00a0"}
          </div>
        );
      }),
    [errorMap, first, visible],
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
            {above}
            {visible.map((_, i) => {
              const lineNo = first + i + 1;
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
            {below}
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
            {above}
            {highlightedLines}
            {below}
          </pre>

          <textarea
            ref={taRef}
            aria-label={ariaLabel}
            value={value}
            readOnly={readOnly}
            onPaste={readOnly ? undefined : onPaste}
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
          <span>YAML</span>
        </div>
      </div>
    </div>
  );
}
