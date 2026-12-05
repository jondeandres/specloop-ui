import { useCallback, useEffect, useRef, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

import AppShell, { type RailSelection } from "./components/AppShell";
import HomeScreen from "./HomeScreen";
import { NewProjectDialog, RemoveProjectDialog } from "./ProjectDialogs";
import ProjectShell from "./ProjectShell";
import SettingsPanel from "./SettingsPanel";
import QuitConfirmDialog from "./run/QuitConfirmDialog";
import { useQuitConfirm } from "./run/useQuitConfirm";
import {
  listProjects,
  newProject,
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
    return () => {
      unlisten.then((off) => off()).catch(() => {});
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
    main = <ProjectShell project={route.project} onRunActiveChange={onRunActiveChange} />;
  } else {
    main = (
      <HomeScreen
        projects={projects}
        error={error}
        onOpenProject={(p) => setRoute({ kind: "project", project: p })}
        onNew={() => setShowNewDialog(true)}
        onOpenFolder={handleOpenFolder}
        onDismissError={() => setError(null)}
        onRequestRemove={setRemoveTarget}
      />
    );
  }

  return (
    <>
      <AppShell
        projects={projects}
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
    </>
  );
}
