import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  Folder,
  Home,
  ListChecks,
  MessageSquare,
  Monitor,
  Moon,
  Network,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Sun,
  type LucideIcon,
} from "lucide-react";

import { fuzzyMatch } from "./fuzzy";
import type { Command, CommandIcon } from "./commands";

/** The lucide icon for each command icon key (prototype `ic(...)`). */
const ICONS: Record<CommandIcon, LucideIcon> = {
  chat: MessageSquare,
  file: FileText,
  arch: Network,
  tasks: ListChecks,
  impl: Play,
  home: Home,
  folder: Folder,
  play: Play,
  stop: Square,
  sync: RefreshCw,
  plus: Plus,
  settings: Settings,
  light: Sun,
  dark: Moon,
  system: Monitor,
};

/**
 * The command palette dialog (R13, prototype S8). A fuzzy-filtered, grouped list
 * of commands driven entirely by the registry it is given: the input filters by
 * subsequence match, ↑/↓ move the selection and Enter runs it; Esc or a click on
 * the backdrop closes it, returning focus to where it was. Unavailable commands
 * stay listed but disabled, with their reason on the right.
 */
export default function CommandPalette({
  commands,
  onClose,
}: {
  commands: Command[];
  /** Close the palette (also used after a command runs). */
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Where focus was before the palette opened, to restore it on close (R13).
  const returnFocus = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return commands;
    return commands.filter((c) => fuzzyMatch(q, `${c.group} ${c.label}`));
  }, [commands, query]);

  // Keep the selection in range as the filter changes.
  useEffect(() => {
    setSelected((s) => Math.min(s, Math.max(0, results.length - 1)));
  }, [results.length]);

  // Focus the input on open; restore focus to the previous element on close.
  useEffect(() => {
    inputRef.current?.focus();
    const prev = returnFocus.current;
    return () => prev?.focus();
  }, []);

  // Keep the selected row scrolled into view as it moves.
  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  function run(command: Command | undefined) {
    if (!command || !command.available.enabled) return;
    command.run();
    onClose();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(s + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(s - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(results[selected]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  // Group the filtered results in order, keeping each command's flat index so
  // the selection and Enter map back to `results`. A `role="listbox"` may only
  // contain `option`/`group` children, so each group is a labelled `group`.
  const groups: { name: string; items: { command: Command; index: number }[] }[] = [];
  results.forEach((command, index) => {
    const last = groups[groups.length - 1];
    if (last && last.name === command.group) last.items.push({ command, index });
    else groups.push({ name: command.group, items: [{ command, index }] });
  });

  return (
    <div
      data-testid="palette-overlay"
      className="absolute inset-0 z-30 grid content-start justify-items-center pt-[90px]"
      style={{ background: "var(--overlay)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-testid="command-palette"
        className="w-[600px] overflow-hidden rounded-xl border border-border bg-bg-raised shadow-pop"
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          placeholder="Type a command or search…"
          aria-label="Search commands"
          autoComplete="off"
          className="w-full border-0 border-b border-border bg-transparent px-4 py-3.5 text-lg outline-none"
        />
        <div
          ref={listRef}
          role="listbox"
          aria-label="Commands"
          data-testid="palette-results"
          // Keyboard navigation runs through the input (arrows move the
          // selection); the scrollable list is made keyboard-reachable too so
          // axe's scrollable-region-focusable rule passes (see the S5 panels).
          tabIndex={0}
          className="max-h-[360px] overflow-auto p-1.5"
        >
          {groups.length === 0 ? (
            <p className="m-0 p-3 text-text-3">No matching commands.</p>
          ) : (
            groups.map((group) => {
              return (
                <div key={group.name} role="group" aria-label={group.name}>
                  <h6
                    aria-hidden="true"
                    className="mx-2.5 mb-1 mt-2 text-xs font-medium text-text-3"
                  >
                    {group.name}
                  </h6>
                  {group.items.map(({ command: c, index: i }) => {
                    const Icon = ICONS[c.icon];
                    const isSelected = i === selected;
                    const reason = c.available.enabled ? null : c.available.reason;
                    const disabled = !c.available.enabled;
                    return (
                      <div
                        key={c.id}
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={disabled}
                        data-testid="palette-item"
                        data-command={c.id}
                        onMouseMove={() => setSelected(i)}
                        onMouseDown={(e) => {
                          // Keep focus in the input; run on click.
                          e.preventDefault();
                          run(c);
                        }}
                        className={[
                          "flex items-center gap-2.5 rounded-md px-2.5 py-2",
                          isSelected ? "bg-bg-muted" : "",
                          disabled ? "cursor-not-allowed text-text-3" : "cursor-pointer",
                        ].join(" ")}
                      >
                        <Icon size={16} aria-hidden="true" className="shrink-0" />
                        <span className="flex-1">{c.label}</span>
                        {reason ? (
                          <span data-testid="palette-reason" className="text-xs text-text-3">
                            {reason}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="flex gap-3.5 border-t border-border px-3.5 py-2 text-xs text-text-3">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> run
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
