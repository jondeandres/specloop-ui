import { ChevronDown, ChevronRight } from "lucide-react";

import type { OutlineEntry } from "./model";

/**
 * The outline rail (R1): a nav landmark with one button per H1–H3 entry, nested
 * by level, and a chevron toggle on entries that have children. Renders nothing
 * when there are no entries. Styled in app.css (`.outline*`), token-only.
 */
export default function DocOutline({
  tree,
  activeKey,
  collapsed,
  onToggle,
  onSelect,
}: {
  tree: OutlineEntry[];
  activeKey: string | null;
  collapsed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onSelect: (key: string) => void;
}) {
  if (tree.length === 0) return null;
  return (
    <nav className="outline" aria-label="Outline" data-testid="outline">
      <OutlineList
        entries={tree}
        activeKey={activeKey}
        collapsed={collapsed}
        onToggle={onToggle}
        onSelect={onSelect}
      />
    </nav>
  );
}

function OutlineList({
  entries,
  activeKey,
  collapsed,
  onToggle,
  onSelect,
}: {
  entries: OutlineEntry[];
  activeKey: string | null;
  collapsed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onSelect: (key: string) => void;
}) {
  return (
    <ul className="outline-list">
      {entries.map((entry) => {
        const hasChildren = entry.children.length > 0;
        const open = !collapsed.has(entry.key);
        return (
          <li key={entry.key} data-testid="outline-item" data-level={entry.level}>
            <div className={`outline-row outline-l${entry.level}`}>
              {hasChildren ? (
                <button
                  type="button"
                  className="outline-toggle"
                  data-testid="outline-toggle"
                  aria-expanded={open}
                  aria-label={`Sub-sections of ${entry.text}`}
                  onClick={() => onToggle(entry.key)}
                >
                  {open ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="outline-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="outline-link"
                data-testid="outline-entry"
                aria-current={entry.key === activeKey ? "location" : undefined}
                onClick={() => onSelect(entry.key)}
              >
                {entry.text}
              </button>
            </div>
            {hasChildren && open ? (
              <OutlineList
                entries={entry.children}
                activeKey={activeKey}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
