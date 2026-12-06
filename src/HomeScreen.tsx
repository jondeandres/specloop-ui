import { Folder, Plus, Trash2, X } from "lucide-react";

import { StatusDot } from "./components/status/StatusDot";
import { StatusIcon, StatusPill } from "./components/status/StatusPill";
import {
  projectStateForSignal,
  statusKeyForProjectState,
  type ProjectState,
} from "./components/status/statusMap";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/**
 * Render an "Open project" error the way the prototype's S1 banner does
 * (prototype S1b): the folder path in bold, then the reason, then "Nothing was
 * added." A `String(e)` may carry a leading `Error: ` (thrown Error) or lead
 * with the quoted path (a Tauri/Display rejection); strip the prefix and bold
 * the path either way.
 */
function OpenErrorText({ error }: { error: string }) {
  const message = error.replace(/^Error:\s*/, "");
  const match = message.match(/^"([^"]+)"\s*(.*)$/s);
  const added = /nothing was added/i.test(message);
  if (!match) {
    return (
      <>
        {message}
        {added ? null : " Nothing was added."}
      </>
    );
  }
  const [, path, rest] = match;
  return (
    <>
      <b>{path}</b> {rest}
      {added ? null : " Nothing was added."}
    </>
  );
}

/** The status pill label the home table uses per project state (prototype S0). */
const HOME_STATUS_LABEL: Record<ProjectState, string | undefined> = {
  idle: "Not started",
  progressing: undefined, // keep the default "In progress"
  running: "Running",
  waiting: undefined, // keep the default "Waiting for you"
  blocked: "Blocked",
  done: "Done",
  checkpoint: "Checkpoint",
};

/**
 * The home screen (R1, prototype S0): a table of every known project with its
 * path, a status pill with the one-line status, a progress bar and done/total,
 * plus a Remove action. With no projects it shows the empty state (S0 empty).
 * "Open project" errors (not a workspace) show as an inline banner (S1b).
 */
export default function HomeScreen({
  projects,
  waiting = {},
  error,
  onOpenProject,
  onNew,
  onOpenFolder,
  onDismissError,
  onRequestRemove,
}: {
  projects: ProjectEntry[];
  /** Projects waiting on the user (R9, S7c): path → pending question count. */
  waiting?: Record<string, number>;
  error: string | null;
  onOpenProject: (project: ProjectEntry) => void;
  onNew: () => void;
  onOpenFolder: () => void;
  onDismissError: () => void;
  onRequestRemove: (project: ProjectEntry) => void;
}) {
  return (
    <>
      {/* The home fills the whole main area (it has no project header). */}
      <div className="row-span-2 overflow-auto px-8 py-7">
        {error && (
          <div
            role="alert"
            data-testid="open-project-error"
            className="mb-5 flex items-center gap-2.5 rounded-lg border border-st-blocked bg-st-blocked-bg px-4 py-2 text-sm"
          >
            <StatusIcon status="blocked" />
            <p className="m-0 flex-1">
              <OpenErrorText error={error} />
            </p>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss"
              className="btn btn-ghost"
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        )}

        <h2 className="mb-1 text-2xl font-semibold tracking-tight">Projects</h2>
        <p className="mb-5 text-text-2">
          Specloop workspaces on this Mac. Open one to plan, follow tasks and run the loop.
        </p>

        <div className="mb-4 flex items-center gap-2">
          <button type="button" onClick={onNew} className="btn btn-pri">
            <Plus size={16} aria-hidden />
            New project
          </button>
          <button type="button" onClick={onOpenFolder} className="btn">
            <Folder size={16} aria-hidden />
            Open project
          </button>
        </div>

        {projects.length === 0 ? (
          <EmptyState onNew={onNew} onOpenFolder={onOpenFolder} />
        ) : (
          <ProjectsTable
            projects={projects}
            waiting={waiting}
            onOpenProject={onOpenProject}
            onRequestRemove={onRequestRemove}
          />
        )}
      </div>
    </>
  );
}

/** The home table (prototype `.ptable`). */
function ProjectsTable({
  projects,
  waiting,
  onOpenProject,
  onRequestRemove,
}: {
  projects: ProjectEntry[];
  waiting: Record<string, number>;
  onOpenProject: (project: ProjectEntry) => void;
  onRequestRemove: (project: ProjectEntry) => void;
}) {
  return (
    <table data-testid="project-list" className="w-full border-collapse">
      <thead>
        <tr>
          <th className="border-b border-border px-2.5 py-1.5 text-left text-xs font-medium text-text-3">
            Project
          </th>
          <th className="border-b border-border px-2.5 py-1.5 text-left text-xs font-medium text-text-3">
            Status
          </th>
          <th className="border-b border-border px-2.5 py-1.5 text-left text-xs font-medium text-text-3">
            Progress
          </th>
          <th className="border-b border-border px-2.5 py-1.5 text-right text-xs font-medium text-text-3">
            Tasks
          </th>
          <th className="border-b border-border px-2.5 py-1.5" />
        </tr>
      </thead>
      <tbody>
        {projects.map((p) => {
          // A pending run question flags the project as waiting (R9, S7c),
          // overriding the persisted loop state.
          const pending = waiting[p.path] ?? 0;
          const state = pending
            ? "waiting"
            : projectStateForSignal(p.loop_signal, { done: p.done, total: p.total });
          const key = statusKeyForProjectState(state);
          const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
          return (
            <tr
              key={p.path}
              data-testid="project-row"
              data-waiting={pending ? "true" : undefined}
              className="hover:[&>td]:bg-bg-subtle"
            >
              <td className="border-b border-border p-2.5 align-middle">
                <button
                  type="button"
                  onClick={() => onOpenProject(p)}
                  className="block w-full text-left"
                >
                  <span className="flex items-center gap-2">
                    <StatusDot state={state} />
                    <b className="font-semibold">{p.name}</b>
                  </span>
                  <span className="mt-0.5 block font-mono text-xs text-text-3">{p.path}</span>
                </button>
              </td>
              <td className="border-b border-border p-2.5 align-middle">
                <StatusPill status={key} label={HOME_STATUS_LABEL[state]} />
                <div className="mt-0.5 text-xs text-text-3">
                  {pending
                    ? `${pending} question${pending === 1 ? "" : "s"} waiting`
                    : p.status_line}
                </div>
              </td>
              <td className="w-[22%] border-b border-border p-2.5 align-middle">
                <div className="h-1.5 overflow-hidden rounded-[3px] bg-bg-muted">
                  <span
                    className="block h-full rounded-[3px] bg-st-done"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </td>
              <td className="border-b border-border p-2.5 text-right align-middle tabular-nums whitespace-nowrap text-text-2">
                {p.total ? `${p.done} / ${p.total}` : "—"}
              </td>
              <td className="border-b border-border p-2.5 text-right align-middle">
                <button
                  type="button"
                  onClick={() => onRequestRemove(p)}
                  aria-label={`Remove ${p.name} from list`}
                  title="Remove from list"
                  className="btn btn-ghost"
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The first-launch empty state (prototype S0 empty). */
function EmptyState({ onNew, onOpenFolder }: { onNew: () => void; onOpenFolder: () => void }) {
  return (
    <div data-testid="projects-empty" className="grid place-items-center py-16 text-center text-text-2">
      <div>
        <div className="mx-auto grid size-11 place-items-center rounded-lg bg-bg-muted text-text-3">
          <Folder size={22} aria-hidden />
        </div>
        <h3 className="mt-3 mb-1 text-lg font-semibold text-text">No projects yet</h3>
        <p className="mx-auto mb-4 max-w-[380px]">
          Create a new Specloop workspace, or open a folder that already has one (with{" "}
          <code>docs/</code> or <code>tasks/</code>).
        </p>
        <div className="flex justify-center gap-2">
          <button type="button" onClick={onNew} className="btn btn-pri">
            <Plus size={16} aria-hidden />
            New project
          </button>
          <button type="button" onClick={onOpenFolder} className="btn">
            <Folder size={16} aria-hidden />
            Open project
          </button>
        </div>
      </div>
    </div>
  );
}
