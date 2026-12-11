"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { SearchIcon } from "lucide-react";
import { rankCommandMatches } from "@/lib/command-search";
import { cn } from "@/lib/utils";

export type CommandSearchItem = {
  id: string;
  label: string;
  description?: string;
  keywords?: readonly string[];
};

export type CommandSearchGroup = {
  id: string;
  label: string;
  items: readonly CommandSearchItem[];
};

export type CommandSearchProps = Omit<ComponentProps<"div">, "children" | "onSelect"> & {
  label: string;
  placeholder?: string;
  groups: readonly CommandSearchGroup[];
  search?: (query: string, signal: AbortSignal) => Promise<readonly CommandSearchGroup[]>;
  onSelect: (item: CommandSearchItem) => void;
  size?: "default" | "sm";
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

export function CommandSearch({
  label,
  placeholder,
  groups,
  search,
  onSelect,
  size = "default",
  labels,
  className,
  ...props
}: CommandSearchProps) {
  const inputId = useId();
  const listId = `${inputId}-list`;
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<SearchResult | null>(null);
  const query = input.trim();
  const current = remote?.query === query ? remote : null;
  const text = { ...defaultLabels, ...labels };

  useEffect(() => {
    const lookup = search;
    if (!open || !query || !lookup) return;

    const controller = new AbortController();
    const run = async () => {
      try {
        const result = await lookup(query, controller.signal);
        if (!controller.signal.aborted) setRemote({ query, groups: result });
      } catch {
        if (!controller.signal.aborted) setRemote({ query, groups: [], failed: true });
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
        (item) => [group.label, item.label, item.description ?? "", ...(item.keywords ?? [])].join(" "),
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
  const selectedId = selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined;
  const loading = Boolean(search && query && !current);

  useEffect(() => {
    if (!open || !selectedId) return;
    const option = document.getElementById(selectedId);
    if (option && listRef.current?.contains(option)) {
      option.scrollIntoView({ block: "nearest" });
    }
  }, [open, selectedId]);

  function choose(item: CommandSearchItem) {
    setOpen(false);
    setInput("");
    setActive(0);
    setRemote(null);
    onSelect(item);
  }

  const compact = size === "sm";

  return (
    <div {...props} data-slot="command-search" className={cn("relative w-full", className)}>
      {compact && (
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
      )}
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
        className={cn(
          "w-full border border-input bg-background outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring",
          compact
            ? "h-8 rounded-lg bg-muted/50 pr-3 pl-8 text-xs transition-colors hover:bg-muted/80 focus-visible:bg-background"
            : "h-11 rounded-2xl px-4 text-sm",
        )}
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
            setActive(!count ? 0 : !open ? (direction > 0 ? 0 : count - 1) : (selectedIndex + direction + count) % count);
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
        <div
          className={cn(
            "absolute top-full z-40 mt-2 overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg motion-safe:transition-opacity motion-safe:duration-150 motion-safe:starting:opacity-0",
            compact ? "right-0 min-w-64 w-72" : "inset-x-0",
          )}
        >
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            aria-busy={loading}
            className="max-h-60 overflow-y-auto overscroll-contain p-1.5"
          >
            {sections.map((section) => (
              <div key={section.id} role="group" aria-label={section.label} className="py-0.5">
                <div aria-hidden="true" className="px-2 py-1 text-xs font-semibold text-muted-foreground">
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
                        <div className="text-xs text-muted-foreground">{item.description}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {(loading || current?.failed || !items.length) && (
            <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">
              {loading ? text.loading : current?.failed ? text.error : text.empty}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
