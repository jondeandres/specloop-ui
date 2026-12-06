import type { ReactNode } from "react";
import { Folder, Home, Monitor, Moon, Plus, Search, Settings, Sun } from "lucide-react";

import type { ProjectEntry } from "../ipc/types/ProjectEntry";
import type { Theme } from "../ipc/types/Theme";
import { useTheme } from "../theme/ThemeProvider";
import { StatusDot } from "./status/StatusDot";
import { projectStateForSignal } from "./status/statusMap";

/** Which rail entry is current, so it reads as selected (prototype `cur`). */
export type RailSelection =
  | { kind: "home" }
  | { kind: "settings" }
  | { kind: "project"; path: string };

/** The next theme in the Light → Dark → System cycle (rail theme button). */
const NEXT_THEME: Record<Theme, Theme> = { light: "dark", dark: "system", system: "light" };
const THEME_LABEL: Record<Theme, string> = { light: "Light", dark: "Dark", system: "System" };
const THEME_ICON: Record<Theme, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

/**
 * The app shell (R1, R12): the project rail on the left — always visible — and a
 * main area. The rail lists every project with a status dot and done/total (or a
 * waiting badge, which arrives with task 028), and carries All projects, New
 * project, Open project…, a Theme toggle and Settings. It matches prototype S0.
 */
export default function AppShell({
  projects,
  waiting = {},
  selection,
  onHome,
  onOpenProject,
  onNew,
  onOpenFolder,
  onSettings,
  main,
}: {
  projects: ProjectEntry[];
  /** Projects waiting on the user (R9, S7c): path → pending question count. */
  waiting?: Record<string, number>;
  selection: RailSelection;
  onHome: () => void;
  onOpenProject: (project: ProjectEntry) => void;
  onNew: () => void;
  onOpenFolder: () => void;
  onSettings: () => void;
  main: ReactNode;
}) {
  const { theme, setTheme } = useTheme();
  const ThemeIcon = THEME_ICON[theme];

  return (
    <div className="grid h-screen min-h-0 grid-cols-[var(--rail-w)_minmax(0,1fr)]">
      <nav
        data-testid="project-rail"
        aria-label="Projects"
        className="flex min-h-0 flex-col border-r border-border bg-bg-subtle p-2"
      >
        <div className="flex items-center gap-2 px-2 pt-1 pb-2 font-semibold">
          <span className="grid size-5 place-items-center rounded-sm bg-accent text-xs font-bold text-accent-fg">
            S
          </span>
          Specloop
        </div>

        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md border border-border bg-bg px-2 py-1.5 text-left text-text-3"
        >
          <Search size={16} aria-hidden />
          <span className="flex-1">Search or run…</span>
          <kbd className="rounded-sm border border-b-2 border-border bg-bg px-1.5 py-0.5 text-[11px] text-text-2">
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onHome}
          aria-current={selection.kind === "home" ? "true" : undefined}
          className={railItemClass(selection.kind === "home")}
        >
          <Home size={16} aria-hidden />
          <span className="flex-1 truncate text-left">All projects</span>
        </button>

        <div className="flex justify-between px-2 pt-3.5 pb-1 text-xs text-text-3">
          <span>Projects</span>
          <span>{projects.length}</span>
        </div>

        {projects.map((p) => {
          const current = selection.kind === "project" && selection.path === p.path;
          // A pending run question overrides the persisted status: the dot shows
          // the waiting state and a question-count badge replaces done/total.
          const pending = waiting[p.path] ?? 0;
          const state = pending
            ? "waiting"
            : projectStateForSignal(p.loop_signal, { done: p.done, total: p.total });
          return (
            <button
              key={p.path}
              type="button"
              data-testid="project-rail-item"
              data-waiting={pending ? "true" : undefined}
              onClick={() => onOpenProject(p)}
              aria-current={current ? "true" : undefined}
              title={pending ? "Waiting for you" : p.status_line}
              className={railItemClass(current)}
            >
              <StatusDot state={state} label={pending ? "Waiting for you" : p.status_line} />
              <span className="flex-1 truncate text-left">{p.name}</span>
              {pending ? (
                <span
                  data-testid="rail-question-badge"
                  aria-label={`${pending} question${pending === 1 ? "" : "s"} waiting`}
                  className="rounded-full bg-st-waiting-bg px-1.5 text-xs font-medium text-st-waiting tabular-nums"
                >
                  {pending}
                </span>
              ) : (
                <span className="text-xs text-text-3 tabular-nums">
                  {p.total ? `${p.done}/${p.total}` : "—"}
                </span>
              )}
            </button>
          );
        })}

        <span className="flex-1" />

        <div className="grid gap-0.5 border-t border-border pt-2">
          <button type="button" onClick={onNew} className={railItemClass(false)}>
            <Plus size={16} aria-hidden />
            <span className="flex-1 truncate text-left">New project</span>
          </button>
          <button type="button" onClick={onOpenFolder} className={railItemClass(false)}>
            <Folder size={16} aria-hidden />
            <span className="flex-1 truncate text-left">Open project…</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme(NEXT_THEME[theme])}
            className={railItemClass(false)}
          >
            <ThemeIcon size={16} aria-hidden />
            <span className="flex-1 truncate text-left">Theme: {THEME_LABEL[theme]}</span>
          </button>
          <button
            type="button"
            data-testid="settings-open"
            onClick={onSettings}
            aria-current={selection.kind === "settings" ? "true" : undefined}
            className={railItemClass(selection.kind === "settings")}
          >
            <Settings size={16} aria-hidden />
            <span className="flex-1 truncate text-left">Settings</span>
          </button>
        </div>
      </nav>

      <div data-testid="app-main" className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]">{main}</div>
    </div>
  );
}

/** A rail nav button; current entries get the muted highlight (prototype `.nav`). */
function railItemClass(current: boolean): string {
  return [
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
    current ? "bg-bg-muted font-medium text-text" : "text-text-2 hover:bg-bg-muted",
  ].join(" ");
}
