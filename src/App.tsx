import { useCallback, useEffect, useRef, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

import AppShell, { type RailSelection } from "./components/AppShell";
import HomeScreen from "./HomeScreen";
import { NewProjectDialog, RemoveProjectDialog } from "./ProjectDialogs";
import ProjectShell, { type ProjectShellHandle } from "./ProjectShell";
import SettingsPanel from "./SettingsPanel";
import QuitConfirmDialog from "./run/QuitConfirmDialog";
import { useQuitConfirm } from "./run/useQuitConfirm";
import CommandPalette from "./palette/CommandPalette";
import { buildCommands } from "./palette/commands";
import { useTheme } from "./theme/ThemeProvider";
import {
  listProjects,
  newProject,
  onAnyRunQuestion,
  onAnyWorkspaceChanged,
  openProject,
  removeProject,
  stopRun,
} from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/** Last path segment, used as the default project name. */
function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

type Route = { kind: "home" } | { kind: "settings" } | { kind: "project"; project: ProjectEntry };

/**
 * Top-level app (R1): the always-visible project rail (via AppShell) plus the
 * current main screen — the home table, a project's shell, or Settings. The
 * project registry and the New/Open/Remove actions live here so the rail can
 * show and act on projects from any screen. Matches prototype S0/S1/S10.
 */
export default function App() {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  // R9 (S7c): projects waiting on the user, path → pending question count, so the
  // rail dot flags them even while the user is on another screen. Driven by the
  // live `run-question` / `run-ended` events, not the persisted registry status.
  const [waiting, setWaiting] = useState<Record<string, number>>({});
  const [route, setRoute] = useState<Route>({ kind: "home" });
  const [error, setError] = useState<string | null>(null);
  const [showNewDialog, setShowNewDialog] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ProjectEntry | null>(null);
  // R7 (prototype S9): the open project whose run is currently active (only one
  // project is open at a time), so closing the app during a run asks for
  // confirmation and stops that run. ProjectShell reports its run state here.
  const activeRunProject = useRef<string | null>(null);
  const onRunActiveChange = useCallback(
    (active: boolean) => {
      activeRunProject.current = active && route.kind === "project" ? route.project.path : null;
    },
    [route],
  );
  const quit = useQuitConfirm(
    () => activeRunProject.current !== null,
    async () => {
      const project = activeRunProject.current;
      if (project) await stopRun(project);
    },
  );

  // R13: the command palette. ⌘K / Ctrl-K toggles it; the open project's shell
  // exposes its navigation and run controls through a ref so palette commands
  // can drive them from here.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shellRef = useRef<ProjectShellHandle | null>(null);
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function refresh() {
    setProjects(await listProjects());
  }

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));

    // R11/ADR-006: the backend watches every registered project, so any project's
    // files changing on disk fires `workspace-changed`. Refresh the list to keep
    // every rail/home status line live, not just the open project's.
    const unlisten = onAnyWorkspaceChanged(() => {
      refresh().catch((e) => setError(String(e)));
    });
    // R9 (S7c): flag/unflag a waiting project on the rail as questions arrive and
    // runs end, across every project (not just the open one).
    const unwatchQ = onAnyRunQuestion((path, pending) => {
      setWaiting((w) => {
        if (pending > 0) return { ...w, [path]: pending };
        if (!(path in w)) return w;
        const { [path]: _gone, ...rest } = w;
        return rest;
      });
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
      unwatchQ.then((off) => off()).catch(() => {});
    };
  }, []);

  /** Pick a folder, scaffold it as a workspace, add it and open it (R1). */
  async function handleCreate(path: string, name: string) {
    setShowNewDialog(false);
    setError(null);
    try {
      const entry = await newProject(path, name);
      await refresh();
      setRoute({ kind: "project", project: entry });
    } catch (e) {
      setError(String(e));
    }
  }

  /** Pick an existing folder; add and open it, or show why it was rejected (R1). */
  async function handleOpenFolder() {
    setError(null);
    const selected = await openFolderDialog({ directory: true, multiple: false });
    if (typeof selected !== "string") return; // cancelled
    try {
      const entry = await openProject(selected, basename(selected));
      await refresh();
      setRoute({ kind: "project", project: entry });
    } catch (e) {
      setError(String(e));
    }
  }

  /** Remove the confirmed project from the registry only — no files touched (R1). */
  async function handleRemove(entry: ProjectEntry) {
    setRemoveTarget(null);
    setError(null);
    try {
      await removeProject(entry.path);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  const selection: RailSelection =
    route.kind === "project"
      ? { kind: "project", path: route.project.path }
      : { kind: route.kind };

  let main;
  if (route.kind === "settings") {
    main = <SettingsPanel />;
  } else if (route.kind === "project") {
    main = (
      <ProjectShell
        key={route.project.path}
        ref={shellRef}
        project={route.project}
        onRunActiveChange={onRunActiveChange}
      />
    );
  } else {
    main = (
      <HomeScreen
        projects={projects}
        waiting={waiting}
        error={error}
        onOpenProject={(p) => setRoute({ kind: "project", project: p })}
        onNew={() => setShowNewDialog(true)}
        onOpenFolder={handleOpenFolder}
        onDismissError={() => setError(null)}
        onRequestRemove={setRemoveTarget}
      />
    );
  }

  // R13: the palette's commands. The open project's run inputs come from the
  // shell's imperative handle; they are null when no project is open, which
  // disables the per-project commands with a reason.
  const shell = route.kind === "project" ? shellRef.current : null;
  const commands = buildCommands({
    projects,
    openProject: route.kind === "project" ? route.project.path : null,
    theme,
    runControlInput: shell?.runControlInput ?? null,
    runPhase: shell?.runPhase ?? null,
    unsyncedChanges: shell?.unsyncedChanges ?? null,
    goHome: () => setRoute({ kind: "home" }),
    goSettings: () => setRoute({ kind: "settings" }),
    openProjectByPath: (path) => {
      const entry = projects.find((p) => p.path === path);
      if (entry) setRoute({ kind: "project", project: entry });
    },
    newProject: () => setShowNewDialog(true),
    openFolder: () => void handleOpenFolder(),
    navigate: (section, planTab) => shellRef.current?.navigate(section, planTab),
    startRun: () => shellRef.current?.startRun(),
    stopRun: () => shellRef.current?.stopRun(),
    syncTasks: () => shellRef.current?.syncTasks(),
    setTheme,
  });

  return (
    <>
      <AppShell
        projects={projects}
        waiting={waiting}
        selection={selection}
        onHome={() => setRoute({ kind: "home" })}
        onOpenProject={(p) => setRoute({ kind: "project", project: p })}
        onNew={() => setShowNewDialog(true)}
        onOpenFolder={handleOpenFolder}
        onSettings={() => setRoute({ kind: "settings" })}
        main={main}
      />
      {showNewDialog && (
        <NewProjectDialog onCancel={() => setShowNewDialog(false)} onCreate={handleCreate} />
      )}
      {removeTarget && (
        <RemoveProjectDialog
          project={removeTarget}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => handleRemove(removeTarget)}
        />
      )}
      {quit.confirming && (
        <QuitConfirmDialog onKeepRunning={quit.keepRunning} onStopAndQuit={quit.stopAndQuit} />
      )}
      {paletteOpen && (
        <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />
      )}
    </>
  );
}
