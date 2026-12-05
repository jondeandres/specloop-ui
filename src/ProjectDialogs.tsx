import { useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/** Last path segment, used as the default project name. */
function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** A centred modal overlay (prototype `.ov` + `.dlg`), used by both dialogs. */
function Overlay({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="absolute inset-0 z-10 grid content-start items-start justify-items-center pt-[90px]"
      style={{ background: "var(--overlay)" }}
    >
      {children}
    </div>
  );
}

/**
 * New project dialog (R1, prototype S1): pick a name and an empty folder, then
 * Create scaffolds the workspace and opens it. The folder is chosen with the
 * native picker via "Choose…"; the name defaults to the folder's basename.
 */
export function NewProjectDialog({
  onCancel,
  onCreate,
}: {
  onCancel: () => void;
  onCreate: (path: string, name: string) => void;
}) {
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");

  async function choose() {
    const selected = await openFolderDialog({ directory: true, multiple: false });
    if (typeof selected !== "string") return; // cancelled
    setFolder(selected);
    if (!name) setName(basename(selected));
  }

  return (
    <Overlay>
      <form
        data-testid="new-project-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (folder) onCreate(folder, name || basename(folder));
        }}
        className="w-[440px] rounded-xl border border-border bg-bg-raised p-5 shadow-pop"
      >
        <h3 className="mb-1.5 text-lg font-semibold">New project</h3>
        <p className="mb-4 text-text-2">
          Creates a Specloop workspace in an empty folder, the same as{" "}
          <code>/specloop:init</code>.
        </p>

        <div className="mb-3 grid gap-1">
          <label htmlFor="np-name" className="font-medium">
            Name
          </label>
          <input
            id="np-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project name"
          />
        </div>

        <div className="mb-3 grid gap-1">
          <label htmlFor="np-folder" className="font-medium">
            Folder
          </label>
          <div className="flex items-center gap-2">
            <input
              id="np-folder"
              className="input font-mono"
              value={folder}
              readOnly
              placeholder="No folder chosen"
              aria-label="Chosen folder"
            />
            <button type="button" className="btn" onClick={choose}>
              Choose…
            </button>
          </div>
          <small className="text-text-3">The folder must be empty.</small>
        </div>

        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn btn-pri" disabled={!folder}>
            Create project
          </button>
        </div>
      </form>
    </Overlay>
  );
}

/**
 * Remove confirmation (R1, prototype S1c): makes clear only the registry entry
 * goes — no files are deleted from the folder.
 */
export function RemoveProjectDialog({
  project,
  onCancel,
  onConfirm,
}: {
  project: ProjectEntry;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Overlay>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={`Remove ${project.name} from the list?`}
        data-testid="remove-project-dialog"
        className="w-[440px] rounded-xl border border-border bg-bg-raised p-5 shadow-pop"
      >
        <h3 className="mb-1.5 text-lg font-semibold">Remove {project.name} from the list?</h3>
        <p className="mb-4 text-text-2">
          The project is only removed from Specloop UI. No files are deleted from{" "}
          <code>{project.path}</code>.
        </p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-dan" onClick={onConfirm}>
            Remove from list
          </button>
        </div>
      </div>
    </Overlay>
  );
}
