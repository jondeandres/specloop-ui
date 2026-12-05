import { useEffect, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

import { listProjects, openProject, removeProject } from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/** Last path segment, used as the default project name. */
function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * R1 — the project list screen: shows every known project with name, path and a
 * one-line status; "Open project" picks a folder (rejected with a message if it
 * is not a workspace); "Remove from list" drops only the registry entry.
 */
export default function ProjectList() {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setProjects(await listProjects());
  }

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));
  }, []);

  async function handleOpen() {
    setError(null);
    const selected = await openFolderDialog({ directory: true, multiple: false });
    if (typeof selected !== "string") return; // cancelled
    try {
      await openProject(selected, basename(selected));
      await refresh();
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
        <button onClick={handleOpen}>Open project</button>
      </header>

      {error && (
        <p role="alert" style={{ color: "#b00020" }}>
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
                border: "1px solid #ddd",
                borderRadius: 8,
                padding: "0.75rem 1rem",
                marginBottom: "0.5rem",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1rem",
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>{p.name}</div>
                <div style={{ color: "#555", fontSize: "0.85rem" }}>{p.path}</div>
                <div style={{ color: "#333", fontSize: "0.85rem" }}>{p.status_line}</div>
              </div>
              <button onClick={() => handleRemove(p.path)}>Remove from list</button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
