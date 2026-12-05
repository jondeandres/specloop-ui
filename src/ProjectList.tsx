import { useEffect, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

import {
  listProjects,
  newProject,
  onAnyWorkspaceChanged,
  openProject,
  removeProject,
} from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/** Last path segment, used as the default project name. */
function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * R1 — the project list screen: shows every known project with name, path and a
 * one-line status; "New project" scaffolds an empty folder as a workspace, adds
 * it and opens its shell; "Open project" picks an existing folder (rejected with
 * a message if it is not a workspace), adds it and opens its shell; "Remove from
 * list" drops only the registry entry; clicking a listed project opens its shell
 * (the parent swaps it in).
 */
export default function ProjectList({
  onOpen,
  onSettings,
}: {
  onOpen: (project: ProjectEntry) => void;
  onSettings: () => void;
}) {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setProjects(await listProjects());
  }

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));

    // R11/ADR-006: the backend watches every registered project, so any project's
    // files changing on disk (by the loop, a terminal, an editor) fires a
    // `workspace-changed` event. Refresh the list to keep every status line live
    // while the list is on screen — not just the open project's.
    const unlisten = onAnyWorkspaceChanged(() => {
      refresh().catch((e) => setError(String(e)));
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
  }, []);

  async function handleNew() {
    setError(null);
    const selected = await openFolderDialog({ directory: true, multiple: false });
    if (typeof selected !== "string") return; // cancelled
    try {
      const entry = await newProject(selected, basename(selected));
      await refresh();
      onOpen(entry); // R1: a new project opens straight into its shell.
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleOpen() {
    setError(null);
    const selected = await openFolderDialog({ directory: true, multiple: false });
    if (typeof selected !== "string") return; // cancelled
    try {
      const entry = await openProject(selected, basename(selected));
      await refresh();
      onOpen(entry); // R1: a valid workspace opens straight into its shell.
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleRemove(path: string) {
    setError(null);
    try {
      await removeProject(path);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
        <h1 style={{ margin: 0 }}>Specloop UI</h1>
        <button onClick={handleNew}>New project</button>
        <button onClick={handleOpen}>Open project</button>
        <button onClick={onSettings} style={{ marginLeft: "auto" }}>
          Settings
        </button>
      </header>

      {error && (
        <p role="alert" style={{ color: "var(--st-blocked)" }}>
          {error}
        </p>
      )}

      {projects.length === 0 ? (
        <p>No projects yet. Open a Specloop workspace folder to get started.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {projects.map((p) => (
            <li
              key={p.path}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "0.75rem 1rem",
                marginBottom: "0.5rem",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1rem",
              }}
            >
              <button
                onClick={() => onOpen(p)}
                style={{
                  flex: 1,
                  textAlign: "left",
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                  font: "inherit",
                }}
              >
                <div style={{ fontWeight: 600 }}>{p.name}</div>
                <div style={{ color: "var(--text-3)", fontSize: "0.85rem" }}>{p.path}</div>
                <div style={{ color: "var(--text-2)", fontSize: "0.85rem" }}>{p.status_line}</div>
              </button>
              <button onClick={() => handleRemove(p.path)}>Remove from list</button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
