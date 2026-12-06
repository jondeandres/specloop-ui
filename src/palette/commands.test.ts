import { describe, expect, it, vi } from "vitest";

import { buildCommands, type CommandContext } from "./commands";
import type { ProjectEntry } from "../ipc/types/ProjectEntry";

function project(path: string, name: string): ProjectEntry {
  return { path, name, done: 1, total: 5, loop_signal: null, status_line: "" };
}

/** A context with a project open, in sync, idle, with work remaining. */
function openContext(over: Partial<CommandContext> = {}): CommandContext {
  return {
    projects: [project("/p/alpha", "alpha"), project("/p/beta", "beta")],
    openProject: "/p/alpha",
    theme: "system",
    runControlInput: {
      done: 1,
      total: 5,
      unsyncedChanges: 0,
      lastSignal: null,
      externalLockHolder: null,
    },
    runPhase: "idle",
    unsyncedChanges: 0,
    goHome: vi.fn(),
    goSettings: vi.fn(),
    openProjectByPath: vi.fn(),
    newProject: vi.fn(),
    openFolder: vi.fn(),
    navigate: vi.fn(),
    startRun: vi.fn(),
    stopRun: vi.fn(),
    syncTasks: vi.fn(),
    setTheme: vi.fn(),
    ...over,
  };
}

/** A context with no project open (home/settings). */
function homeContext(over: Partial<CommandContext> = {}): CommandContext {
  return openContext({
    openProject: null,
    runControlInput: null,
    runPhase: null,
    unsyncedChanges: null,
    ...over,
  });
}

const find = (cmds: ReturnType<typeof buildCommands>, id: string) =>
  cmds.find((c) => c.id === id)!;

describe("buildCommands registry (R13)", () => {
  it("lists the required commands in their groups", () => {
    const cmds = buildCommands(openContext());
    const labels = cmds.map((c) => c.label);
    for (const expected of [
      "Plan · Chat",
      "Plan · Spec",
      "Plan · Architecture",
      "Tasks",
      "Implementation",
      "All projects",
      "Settings",
      "New project…",
      "Open project…",
      "Sync tasks with spec",
      "Theme: Light",
      "Theme: Dark",
      "Theme: System",
    ]) {
      expect(labels).toContain(expected);
    }
    // Start/Resume and Stop are both present.
    expect(cmds.some((c) => c.group === "Loop" && /start|resume/i.test(c.label))).toBe(true);
    expect(cmds.some((c) => c.id === "loop-stop")).toBe(true);
  });

  it("adds an Open command per registered project", () => {
    const cmds = buildCommands(openContext());
    const opens = cmds.filter((c) => c.group === "Projects" && c.label.startsWith("Open "));
    expect(opens.map((c) => c.label)).toEqual(
      expect.arrayContaining(["Open alpha", "Open beta"]),
    );
  });

  it("runs the matching action", () => {
    const ctx = openContext();
    const cmds = buildCommands(ctx);
    find(cmds, "nav-plan-spec").run();
    expect(ctx.navigate).toHaveBeenCalledWith("plan", "spec");
    find(cmds, "nav-tasks").run();
    expect(ctx.navigate).toHaveBeenCalledWith("tasks", undefined);
    find(cmds, "open-project-/p/beta").run();
    expect(ctx.openProjectByPath).toHaveBeenCalledWith("/p/beta");
    find(cmds, "theme-dark").run();
    expect(ctx.setTheme).toHaveBeenCalledWith("dark");
  });
});

describe("command availability (R13 — disabled with a reason)", () => {
  it("disables the per-project commands with a reason when no project is open", () => {
    const cmds = buildCommands(homeContext());
    for (const id of ["nav-plan-chat", "nav-tasks", "nav-impl"]) {
      const a = find(cmds, id).available;
      expect(a.enabled).toBe(false);
      if (!a.enabled) expect(a.reason).toMatch(/open a project/i);
    }
    // Home / Settings / New / Open folder / themes stay available.
    expect(find(cmds, "nav-home").available.enabled).toBe(true);
    expect(find(cmds, "nav-settings").available.enabled).toBe(true);
    expect(find(cmds, "new-project").available.enabled).toBe(true);
    expect(find(cmds, "theme-light").available.enabled).toBe(true);
  });

  it("Start/Resume uses the R7 rules — disabled out of sync", () => {
    const cmds = buildCommands(
      openContext({
        runControlInput: { done: 0, total: 5, unsyncedChanges: 2, lastSignal: null, externalLockHolder: null },
        unsyncedChanges: 2,
      }),
    );
    const a = find(cmds, "loop-start").available;
    expect(a.enabled).toBe(false);
    if (!a.enabled) expect(a.reason).toMatch(/out of sync/i);
  });

  it("Start enabled when R7 allows it", () => {
    const cmds = buildCommands(openContext());
    // done 1 of 5, in sync, idle, no external lock → Resume enabled.
    expect(find(cmds, "loop-resume").available.enabled).toBe(true);
  });

  it("Start disabled while a run is active; Stop enabled", () => {
    const cmds = buildCommands(openContext({ runPhase: "running" }));
    const start = find(cmds, "loop-start").available;
    expect(start.enabled).toBe(false);
    if (!start.enabled) expect(start.reason).toMatch(/already active/i);
    expect(find(cmds, "loop-stop").available.enabled).toBe(true);
  });

  it("Stop disabled while idle", () => {
    const cmds = buildCommands(openContext({ runPhase: "idle" }));
    const a = find(cmds, "loop-stop").available;
    expect(a.enabled).toBe(false);
    if (!a.enabled) expect(a.reason).toMatch(/no run/i);
  });

  it("Sync tasks needs unsynced changes", () => {
    const none = find(buildCommands(openContext({ unsyncedChanges: 0 })), "sync-tasks").available;
    expect(none.enabled).toBe(false);
    if (!none.enabled) expect(none.reason).toMatch(/no unsynced/i);

    expect(find(buildCommands(openContext({ unsyncedChanges: 1 })), "sync-tasks").available.enabled).toBe(true);

    const noProj = find(buildCommands(homeContext()), "sync-tasks").available;
    expect(noProj.enabled).toBe(false);
    if (!noProj.enabled) expect(noProj.reason).toMatch(/open a project/i);
  });
});
