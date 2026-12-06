// The command palette's registry (R13, prototype S8). A typed list of commands
// grouped as in the prototype (Navigate / Projects / Loop / Tasks / Appearance),
// each with an `enabled()` that returns a reason when it cannot run right now.
// Built purely from a context (the registry, the open project's run state and
// the actions to invoke), so the whole availability logic is unit-tested here
// and `CommandPalette` only renders and runs the result.

import type { ProjectEntry } from "../ipc/types/ProjectEntry";
import type { Theme } from "../ipc/types/Theme";
import { runControl, type RunControlInput, type RunPhase } from "../run/control";

/** The groups shown in the palette, in order (prototype `CMDS` headings). */
export type CommandGroup = "Navigate" | "Projects" | "Loop" | "Tasks" | "Appearance";

/** The lucide icon name a command shows (kept as a key, mapped in the view). */
export type CommandIcon =
  | "chat"
  | "file"
  | "arch"
  | "tasks"
  | "impl"
  | "home"
  | "folder"
  | "play"
  | "stop"
  | "sync"
  | "plus"
  | "settings"
  | "light"
  | "dark"
  | "system";

/** Whether a command can run now, and if not, the reason shown beside it. */
export type CommandAvailability = { enabled: true } | { enabled: false; reason: string };

/** One palette command. `run` performs the action; `enabled` gates it. */
export interface Command {
  id: string;
  group: CommandGroup;
  label: string;
  icon: CommandIcon;
  /** Why the command is or is not available right now (prototype greyed row). */
  available: CommandAvailability;
  /** Perform the command (navigate, start/stop the run, switch theme, …). */
  run: () => void;
}

/** A plan sub-tab the palette can jump to (mirrors ProjectShell's PlanTabId). */
export type PlanTab = "chat" | "spec" | "arch";
/** A section the palette can jump to (mirrors ProjectShell's SectionId). */
export type Section = "plan" | "tasks" | "impl";

/**
 * Everything the registry needs to build the commands. The open project's run
 * inputs (`runControlInput`, `runPhase`) and actions are null/absent when no
 * project is open, which disables the per-project commands with a reason.
 */
export interface CommandContext {
  /** Every registered project (for the "Open <project>" commands). */
  projects: ProjectEntry[];
  /** The currently open project's path, or null on home/settings. */
  openProject: string | null;
  /** The current theme preference, to mark the active appearance command. */
  theme: Theme;

  /** The open project's run inputs for Start/Resume (R7), or null. */
  runControlInput: RunControlInput | null;
  /** The open project's live run phase (R7), or null when no project is open. */
  runPhase: RunPhase | null;
  /** Unsynced spec changes for the open project (gates Sync tasks), or null. */
  unsyncedChanges: number | null;

  // Actions. The navigation/project ones are always present; the per-project
  // ones are invoked only for commands whose `enabled` already required a project.
  goHome: () => void;
  goSettings: () => void;
  openProjectByPath: (path: string) => void;
  newProject: () => void;
  openFolder: () => void;
  navigate: (section: Section, planTab?: PlanTab) => void;
  startRun: () => void;
  stopRun: () => void;
  syncTasks: () => void;
  setTheme: (theme: Theme) => void;
}

/** The reason per-project commands show when no project is open. */
const NO_PROJECT = "Open a project first.";

const AVAILABLE: CommandAvailability = { enabled: true };
const disabled = (reason: string): CommandAvailability => ({ enabled: false, reason });

/**
 * Build the palette's command list for the current context (R13). Order and
 * grouping follow the prototype: Navigate (the open project's screens + home +
 * settings), Projects (open each, new, open folder), Loop (Start/Resume, Stop),
 * Tasks (Sync), Appearance (the three themes).
 */
export function buildCommands(ctx: CommandContext): Command[] {
  const hasProject = ctx.openProject !== null;
  const cmds: Command[] = [];

  // Navigate — the open project's screens (disabled with a reason when none is
  // open), then the always-available home and settings.
  const nav = (
    id: string,
    label: string,
    icon: CommandIcon,
    section: Section,
    planTab?: PlanTab,
  ): Command => ({
    id,
    group: "Navigate",
    label,
    icon,
    available: hasProject ? AVAILABLE : disabled(NO_PROJECT),
    run: () => ctx.navigate(section, planTab),
  });

  cmds.push(
    nav("nav-plan-chat", "Plan · Chat", "chat", "plan", "chat"),
    nav("nav-plan-spec", "Plan · Spec", "file", "plan", "spec"),
    nav("nav-plan-arch", "Plan · Architecture", "arch", "plan", "arch"),
    nav("nav-tasks", "Tasks", "tasks", "tasks"),
    nav("nav-impl", "Implementation", "impl", "impl"),
    { id: "nav-home", group: "Navigate", label: "All projects", icon: "home", available: AVAILABLE, run: ctx.goHome },
    { id: "nav-settings", group: "Navigate", label: "Settings", icon: "settings", available: AVAILABLE, run: ctx.goSettings },
  );

  // Projects — open each registered project, plus New / Open project.
  for (const p of ctx.projects) {
    cmds.push({
      id: `open-project-${p.path}`,
      group: "Projects",
      label: `Open ${p.name}`,
      icon: "folder",
      available: AVAILABLE,
      run: () => ctx.openProjectByPath(p.path),
    });
  }
  cmds.push(
    { id: "new-project", group: "Projects", label: "New project…", icon: "plus", available: AVAILABLE, run: ctx.newProject },
    { id: "open-folder", group: "Projects", label: "Open project…", icon: "folder", available: AVAILABLE, run: ctx.openFolder },
  );

  // Loop — Start/Resume reuses R7's rules (task 027's `runControl`); Stop is
  // available only while a run is active.
  cmds.push(startCommand(ctx), stopCommand(ctx));

  // Tasks — Sync needs an open project with unsynced spec changes.
  cmds.push({
    id: "sync-tasks",
    group: "Tasks",
    label: "Sync tasks with spec",
    icon: "sync",
    available: syncAvailability(ctx),
    run: ctx.syncTasks,
  });

  // Appearance — the three themes; the active one is still runnable (a no-op
  // re-selection), matching the prototype.
  const themeCmd = (theme: Theme, label: string, icon: CommandIcon): Command => ({
    id: `theme-${theme}`,
    group: "Appearance",
    label,
    icon,
    available: AVAILABLE,
    run: () => ctx.setTheme(theme),
  });
  cmds.push(
    themeCmd("light", "Theme: Light", "light"),
    themeCmd("dark", "Theme: Dark", "dark"),
    themeCmd("system", "Theme: System", "system"),
  );

  return cmds;
}

/** The Start/Resume command, gated by R7's run-control rules (task 027). */
function startCommand(ctx: CommandContext): Command {
  // No open project: the control cannot be evaluated — disable with that reason.
  if (ctx.runControlInput === null || ctx.runPhase === null) {
    return {
      id: "loop-start",
      group: "Loop",
      label: "Start loop",
      icon: "play",
      available: disabled(NO_PROJECT),
      run: ctx.startRun,
    };
  }
  // A run already active: Start is not offered (Stop is) — prototype's reason.
  if (ctx.runPhase !== "idle") {
    return {
      id: "loop-start",
      group: "Loop",
      label: "Resume loop",
      icon: "play",
      available: disabled("A run is already active."),
      run: ctx.startRun,
    };
  }
  const control = runControl(ctx.runControlInput);
  return {
    id: control.kind === "resume" ? "loop-resume" : "loop-start",
    group: "Loop",
    label: control.kind === "resume" ? "Resume loop" : "Start loop",
    icon: "play",
    available: control.enabled ? AVAILABLE : disabled(control.reason ?? NO_PROJECT),
    run: ctx.startRun,
  };
}

/** The Stop command — available only while a run is running or waiting (R7). */
function stopCommand(ctx: CommandContext): Command {
  const active = ctx.runPhase === "running" || ctx.runPhase === "waiting";
  return {
    id: "loop-stop",
    group: "Loop",
    label: "Stop after current step",
    icon: "stop",
    available: active ? AVAILABLE : disabled("No run is active."),
    run: ctx.stopRun,
  };
}

/** Sync tasks needs an open project with unsynced spec changes (R13/R6). */
function syncAvailability(ctx: CommandContext): CommandAvailability {
  if (ctx.openProject === null || ctx.unsyncedChanges === null) {
    return disabled(NO_PROJECT);
  }
  if (ctx.unsyncedChanges === 0) {
    return disabled("No unsynced spec changes.");
  }
  return AVAILABLE;
}
