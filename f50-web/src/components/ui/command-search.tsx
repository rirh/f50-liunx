"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { CornerDownLeftIcon, SearchIcon, XIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { rankCommandMatches } from "@/lib/command-search";
import { cn } from "@/lib/utils";

export type CommandSearchItem = {
  id: string;
  label: string;
  description?: string;
  keywords?: readonly string[];
  icon?: ReactNode;
};

export type CommandSearchGroup = {
  id: string;
  label: string;
  items: readonly CommandSearchItem[];
};

export type CommandSearchProps = Omit<
  ComponentProps<"div">,
  "children" | "onSelect"
> & {
  label: string;
  placeholder?: string;
  groups: readonly CommandSearchGroup[];
  search?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly CommandSearchGroup[]>;
  onSelect: (item: CommandSearchItem) => void;
  labels?: Partial<typeof defaultLabels>;
};

const defaultLabels = {
  empty: "No results",
  loading: "Searching…",
  error: "Search is unavailable",
};

type SearchResult = {
  query: string;
  groups: readonly CommandSearchGroup[];
  failed?: boolean;
};

function useCommandSearchState({
  open,
  groups,
  search,
  onSelect,
  onClose,
}: {
  open: boolean;
  groups: readonly CommandSearchGroup[];
  search?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly CommandSearchGroup[]>;
  onSelect: (item: CommandSearchItem) => void;
  onClose: () => void;
}) {
  const inputId = useId();
  const listId = `${inputId}-list`;
  const listRef = useRef<HTMLDivElement>(null);
  const [input, setInput] = useState("");
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<SearchResult | null>(null);
  const query = input.trim();
  const current = remote?.query === query ? remote : null;

  useEffect(() => {
    const lookup = search;
    if (!open || !query || !lookup) return;

    const controller = new AbortController();
    const run = async () => {
      try {
        const result = await lookup(query, controller.signal);
        if (!controller.signal.aborted) setRemote({ query, groups: result });
      } catch {
        if (!controller.signal.aborted)
          setRemote({ query, groups: [], failed: true });
      }
    };

    const timer = window.setTimeout(() => void run(), 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, search]);

  const sections = useMemo(() => {
    const local = groups.map((group) => ({
      ...group,
      id: `local-${group.id}`,
      items: rankCommandMatches(
        group.items,
        query,
        (item) => item.label,
        (item) =>
          [
            group.label,
            item.label,
            item.description ?? "",
            ...(item.keywords ?? []),
          ].join(" "),
      ),
    }));
    const external = (current?.groups ?? []).map((group) => ({
      ...group,
      id: `remote-${group.id}`,
    }));

    let offset = 0;
    return [...local, ...external]
      .filter((section) => section.items.length > 0)
      .map((section) => {
        const start = offset;
        offset += section.items.length;
        return { ...section, start };
      });
  }, [current, groups, query]);

  const items = sections.flatMap((section) => section.items);
  const selectedIndex = Math.min(active, items.length - 1);
  const selectedId =
    selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined;
  const loading = Boolean(search && query && !current);

  useEffect(() => {
    if (!open || !selectedId) return;
    const option = document.getElementById(selectedId);
    if (option && listRef.current?.contains(option)) {
      option.scrollIntoView({ block: "nearest" });
    }
  }, [open, selectedId]);

  const reset = useCallback(() => {
    setInput("");
    setActive(0);
    setRemote(null);
  }, []);

  const choose = useCallback(
    (item: CommandSearchItem) => {
      onClose();
      reset();
      onSelect(item);
    },
    [onClose, onSelect, reset],
  );

  return {
    listId,
    listRef,
    input,
    setInput,
    setActive,
    setRemote,
    sections,
    items,
    selectedIndex,
    selectedId,
    loading,
    failed: Boolean(current?.failed),
    reset,
    choose,
  };
}

export function CommandSearch({
  label,
  placeholder,
  groups,
  search,
  onSelect,
  labels,
  className,
  ...props
}: CommandSearchProps) {
  const [open, setOpen] = useState(false);
  const text = { ...defaultLabels, ...labels };
  const close = useCallback(() => setOpen(false), []);
  const {
    listId,
    listRef,
    input,
    setInput,
    setActive,
    setRemote,
    sections,
    items,
    selectedIndex,
    selectedId,
    loading,
    failed,
    choose,
  } = useCommandSearchState({
    open,
    groups,
    search,
    onSelect,
    onClose: close,
  });

  return (
    <div
      {...props}
      data-slot="command-search"
      className={cn("relative w-full", className)}
    >
      <input
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-activedescendant={open ? selectedId : undefined}
        autoComplete="off"
        placeholder={placeholder}
        role="combobox"
        type="text"
        value={input}
        className="h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setInput(event.target.value);
          setActive(0);
          setRemote(null);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const direction = event.key === "ArrowDown" ? 1 : -1;
            const count = items.length;
            setOpen(true);
            setActive(
              !count
                ? 0
                : !open
                  ? direction > 0
                    ? 0
                    : count - 1
                  : (selectedIndex + direction + count) % count,
            );
          } else if (event.key === "Enter" && open && selectedIndex >= 0) {
            event.preventDefault();
            choose(items[selectedIndex]);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg motion-safe:transition-opacity motion-safe:duration-150 motion-safe:starting:opacity-0">
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            aria-busy={loading}
            className="max-h-60 overflow-y-auto overscroll-contain p-1.5"
          >
            {sections.map((section) => (
              <div
                key={section.id}
                role="group"
                aria-label={section.label}
                className="py-0.5"
              >
                <div
                  aria-hidden="true"
                  className="px-2 py-1 text-xs font-semibold text-muted-foreground"
                >
                  {section.label}
                </div>
                {section.items.map((item, index) => {
                  const position = section.start + index;
                  return (
                    <div
                      id={`${listId}-${position}`}
                      key={item.id}
                      role="option"
                      aria-selected={position === selectedIndex}
                      className="cursor-pointer rounded-xl px-2 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerMove={(event) => {
                        if (event.pointerType === "mouse") setActive(position);
                      }}
                      onClick={() => choose(item)}
                    >
                      <div className="font-medium">{item.label}</div>
                      {item.description && (
                        <div className="text-xs text-muted-foreground">
                          {item.description}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {(loading || failed || !items.length) && (
            <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">
              {loading ? text.loading : failed ? text.error : text.empty}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const defaultDialogLabels = {
  ...defaultLabels,
  trigger: "Search…",
  navigate: "Navigate",
  open: "Open",
  close: "Close",
  clear: "Clear search",
};

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(
    navigator.platform || navigator.userAgent,
  );
}

export type CommandSearchDialogProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shortcut key paired with Meta (Win/Cmd) or Ctrl. Pass false to disable. Defaults to "k". */
  shortcut?: string | false;
  label: string;
  placeholder?: string;
  groups: readonly CommandSearchGroup[];
  search?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly CommandSearchGroup[]>;
  onSelect: (item: CommandSearchItem) => void;
  labels?: Partial<typeof defaultDialogLabels>;
  className?: string;
};

export function CommandSearchDialog({
  open: controlledOpen,
  onOpenChange,
  shortcut = "k",
  label,
  placeholder,
  groups,
  search,
  onSelect,
  labels,
  className,
}: CommandSearchDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const inputRef = useRef<HTMLInputElement>(null);
  const text = { ...defaultDialogLabels, ...labels };
  const isMac = useMemo(() => isApplePlatform(), []);
  const modifierLabel = isMac ? "⌘" : "Win";
  const keyLabel = shortcut === false ? "" : shortcut.toUpperCase();

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const close = useCallback(() => setOpen(false), [setOpen]);
  const {
    listId,
    listRef,
    input,
    setInput,
    setActive,
    setRemote,
    sections,
    items,
    selectedIndex,
    selectedId,
    loading,
    failed,
    reset,
    choose,
  } = useCommandSearchState({
    open,
    groups,
    search,
    onSelect,
    onClose: close,
  });

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) reset();
    },
    [setOpen, reset],
  );

  useEffect(() => {
    if (shortcut === false) return;
    const targetKey = shortcut.toLowerCase();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === targetKey
      ) {
        event.preventDefault();
        handleOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcut, open, handleOpenChange]);

  return (
    <>
      <button
        type="button"
        data-slot="command-search-trigger"
        aria-label={label}
        aria-keyshortcuts={
          shortcut === false ? undefined : `Meta+${keyLabel} Control+${keyLabel}`
        }
        onClick={() => handleOpenChange(true)}
        className={cn(
          "inline-flex h-8 items-center justify-center gap-2 rounded-xl border border-transparent text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "size-8 sm:w-auto sm:min-w-44 sm:justify-between sm:border-border/70 sm:bg-muted/40 sm:px-2.5 sm:hover:bg-muted/80 md:min-w-52",
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <SearchIcon className="size-4 shrink-0 sm:size-3.5" />
          <span className="hidden truncate text-xs sm:inline">
            {text.trigger}
          </span>
        </span>
        {shortcut !== false && (
          <KbdGroup className="hidden shrink-0 sm:inline-flex">
            <Kbd className="h-5 min-w-5 rounded-md px-1 text-[11px]">
              {modifierLabel}
            </Kbd>
            <Kbd className="h-5 min-w-5 rounded-md px-1 text-[11px]">
              {keyLabel}
            </Kbd>
          </KbdGroup>
        )}
      </button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          showCloseButton={false}
          className="top-[18%] translate-y-0 gap-0 overflow-hidden border border-border/70 p-0 sm:max-w-lg"
        >
          <DialogTitle className="sr-only">{label}</DialogTitle>
          <DialogDescription className="sr-only">
            {placeholder ?? label}
          </DialogDescription>

          <div
            data-slot="command-search"
            className="flex flex-col bg-popover text-popover-foreground"
          >
            <div className="flex items-center gap-2.5 border-b border-border/70 px-3.5">
              <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                autoFocus
                aria-label={label}
                aria-autocomplete="list"
                aria-controls={listId}
                aria-expanded={open}
                aria-activedescendant={selectedId}
                autoComplete="off"
                placeholder={placeholder}
                role="combobox"
                type="text"
                value={input}
                className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                onChange={(event) => {
                  setInput(event.target.value);
                  setActive(0);
                  setRemote(null);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const direction = event.key === "ArrowDown" ? 1 : -1;
                    const count = items.length;
                    setActive(
                      !count ? 0 : (selectedIndex + direction + count) % count,
                    );
                  } else if (event.key === "Enter" && selectedIndex >= 0) {
                    event.preventDefault();
                    choose(items[selectedIndex]);
                  }
                }}
              />
              {input && (
                <button
                  type="button"
                  aria-label={text.clear}
                  onClick={() => {
                    reset();
                    inputRef.current?.focus();
                  }}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              )}
              <Kbd className="hidden h-5 min-w-5 shrink-0 rounded-md px-1.5 text-[11px] sm:inline-flex">
                Esc
              </Kbd>
            </div>

            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label={label}
              aria-busy={loading}
              className="max-h-[min(56vh,22rem)] overflow-y-auto overscroll-contain p-2"
            >
              {sections.map((section) => (
                <div
                  key={section.id}
                  role="group"
                  aria-label={section.label}
                  className="py-1 first:pt-0 last:pb-0"
                >
                  <div
                    aria-hidden="true"
                    className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground"
                  >
                    {section.label}
                  </div>
                  {section.items.map((item, index) => {
                    const position = section.start + index;
                    return (
                      <div
                        id={`${listId}-${position}`}
                        key={item.id}
                        role="option"
                        aria-selected={position === selectedIndex}
                        className="group flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm transition-colors aria-selected:bg-accent aria-selected:text-accent-foreground"
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerMove={(event) => {
                          if (event.pointerType === "mouse")
                            setActive(position);
                        }}
                        onClick={() => choose(item)}
                      >
                        {item.icon && (
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground transition-colors group-aria-selected:bg-background/80 group-aria-selected:text-accent-foreground">
                            {item.icon}
                          </span>
                        )}
                        <span className="min-w-0 truncate font-medium">
                          {item.label}
                        </span>
                        {item.description && (
                          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground/80 group-aria-selected:text-accent-foreground/70">
                            {item.description}
                          </span>
                        )}
                        <CornerDownLeftIcon className="hidden size-3.5 shrink-0 opacity-60 group-aria-selected:block" />
                      </div>
                    );
                  })}
                </div>
              ))}

              {(loading || failed || !items.length) && (
                <p
                  role="status"
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  {loading ? text.loading : failed ? text.error : text.empty}
                </p>
              )}
            </div>

            <div className="hidden items-center justify-between border-t border-border/70 bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground sm:flex">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <KbdGroup>
                    <Kbd className="h-5 min-w-5 rounded-md px-1 text-[11px]">
                      ↑
                    </Kbd>
                    <Kbd className="h-5 min-w-5 rounded-md px-1 text-[11px]">
                      ↓
                    </Kbd>
                  </KbdGroup>
                  <span>{text.navigate}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Kbd className="h-5 min-w-5 rounded-md px-1 text-[11px]">
                    ↵
                  </Kbd>
                  <span>{text.open}</span>
                </span>
              </div>
              <span className="inline-flex items-center gap-1.5">
                <Kbd className="h-5 min-w-5 rounded-md px-1.5 text-[11px]">
                  Esc
                </Kbd>
                <span>{text.close}</span>
              </span>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
