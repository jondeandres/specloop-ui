import { useState } from "react";
import { Lock } from "lucide-react";

import Prose from "./components/Prose";
import { CheckpointMarker, StatusIcon, StatusPill } from "./components/status/StatusPill";
import { statusKeyForTask } from "./components/status/statusMap";
import type { SpecChange } from "./ipc/types/SpecChange";
import type { Task } from "./ipc/types/Task";
import type { Workspace } from "./ipc/types/Workspace";

/** Human label for a task's meta line, e.g. `3 attempts` / `0 attempts`. */
function attemptsLabel(n: number): string {
  return `${n} attempt${n === 1 ? "" : "s"}`;
}

/** One left-list row: status icon, mono id, title (prototype `.tr`, S6). */
function TaskRow({
  task,
  active,
  onSelect,
}: {
  task: Task;
  active: boolean;
  onSelect: () => void;
}) {
  const obsolete = task.status === "obsolete";
  return (
    <button
      type="button"
      data-testid="task-row"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      title={task.type === "checkpoint" ? "Checkpoint" : undefined}
      className="grid w-full grid-cols-[16px_32px_minmax(0,1fr)] items-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-bg-muted aria-[current=true]:bg-bg-muted"
    >
      <StatusIcon status={statusKeyForTask(task.status)} />
      <span className="font-mono text-xs text-text-3">{task.id}</span>
      <span
        className={[
          "flex items-center gap-1 truncate",
          obsolete ? "text-text-3 line-through" : "",
        ].join(" ")}
      >
        {task.type === "checkpoint" ? <CheckpointMarker /> : null}
        <span className="truncate">{task.title}</span>
      </span>
    </button>
  );
}

/** One labelled detail block (prototype `.td h5` + body); hidden when empty. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <h5 className="mt-5 mb-1.5 text-xs font-medium text-text-3">{label}</h5>
      {children}
    </>
  );
}

/** The detail pane for the selected task: every Task field R6 lists (S6). */
function TaskDetails({ task }: { task: Task }) {
  const meta = [
    task.type === "checkpoint" ? "Checkpoint" : "Build",
    task.repo ? `repo ${task.repo}` : null,
    task.origin ? `from ${task.origin}` : null,
    attemptsLabel(task.attempts),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article
      aria-label="task details"
      data-testid="task-detail"
      className="min-w-0 overflow-auto px-8 py-6"
    >
      <div className="flex items-center gap-2.5">
        <StatusPill status={statusKeyForTask(task.status)} />
        <span className="text-xs text-text-3">{meta}</span>
      </div>

      <h2 className="mt-2.5 mb-2.5 text-xl tracking-tight">
        <span className="font-mono font-medium text-text-3">{task.id}</span> {task.title}
      </h2>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-3">
        <span>Covers</span>
        <span className="text-text-2">
          {task.covers.length > 0 ? task.covers.join(", ") : "none"}
        </span>
        <span className="ml-2">Depends on</span>
        <span className="text-text-2">
          {task.depends_on.length > 0 ? task.depends_on.join(", ") : "none"}
        </span>
      </div>

      {task.description && (
        <Field label="Description">
          {/* Rendered markdown (same renderer as the spec): inline code, emphasis
              and lists in the description read as rich text, not raw markup (S6). */}
          <Prose compact className="max-w-[72ch] text-sm" data-testid="task-description">
            {task.description}
          </Prose>
        </Field>
      )}

      {task.acceptance_criteria.length > 0 && (
        <Field label="Acceptance criteria">
          <ul className="m-0 max-w-[72ch] list-disc pl-[18px] text-sm" data-testid="task-criteria">
            {task.acceptance_criteria.map((c, i) => (
              <li key={i}>
                <Prose compact>{c}</Prose>
              </li>
            ))}
          </ul>
        </Field>
      )}

      {task.validation.length > 0 && (
        <Field label="Validation">
          {task.validation.map((v, i) => (
            <div key={i} className="mb-2">
              <div className="mb-0.5 text-xs text-text-2">{v.name}</div>
              <pre className="m-0 overflow-x-auto rounded-md border border-border bg-bg-subtle px-2.5 py-1.5 font-mono text-xs">
                {v.run}
              </pre>
            </div>
          ))}
        </Field>
      )}

      {task.notes.length > 0 && (
        <Field label="Notes">
          {task.notes.map((n, i) => (
            <div
              key={i}
              className="mb-2 rounded-md border border-border bg-bg-subtle px-2.5 py-2 text-sm"
            >
              <div className="text-xs text-text-3">
                {[n.kind, n.date].filter(Boolean).join(" · ")}
              </div>
              {n.text && <div className="mt-1 whitespace-pre-wrap">{n.text}</div>}
            </div>
          ))}
        </Field>
      )}

      <div className="mt-6 flex items-center gap-2 border-t border-border pt-3 text-xs text-text-3">
        <Lock size={14} aria-hidden />
        Tasks are read-only here. They change through the spec: edit it in Plan, then sync tasks.
      </div>
    </article>
  );
}

/** The amber unsynced banner (prototype `.banner.warn`, S6) + Sync tasks. */
function UnsyncedBanner({ changes, onSyncTasks }: { changes: SpecChange[]; onSyncTasks?: () => void }) {
  const n = changes.length;
  return (
    <div
      role="status"
      data-testid="unsynced-banner"
      className="flex items-center gap-2.5 border-b border-border bg-st-waiting-bg px-4 py-2 text-sm"
    >
      <StatusIcon status="waiting" />
      <p className="m-0 flex-1">
        <b>
          {n} spec change{n === 1 ? "" : "s"} not synced to tasks:
        </b>{" "}
        {changes.map((c, i) => (
          <span key={c.id}>
            {i > 0 ? "; " : ""}
            <span className="font-mono">{c.id}</span> · {c.summary}
          </span>
        ))}
      </p>
      <button
        type="button"
        data-testid="sync-tasks"
        disabled={!onSyncTasks}
        onClick={onSyncTasks}
        className="btn btn-pri"
      >
        Sync tasks
      </button>
    </div>
  );
}

/**
 * R6 — the Tasks section (prototype S6): a left list of every task in execution
 * order (status icon, mono id, title; obsolete struck through, checkpoints
 * marked) and a detail pane with every Task field and a read-only footer. An
 * amber banner lists any unsynced spec changes with a (disabled until task 021)
 * Sync tasks action. Styling is tokens-only via Tailwind utilities and the
 * shared .btn classes — no inline colours (raw-colour scan + noInlineStyles).
 */
export default function TasksSection({
  workspace,
  onSyncTasks,
}: {
  workspace: Workspace;
  /** Send `/specloop:tasks-sync` to the plan chat (R4/R6); banner enabled when set. */
  onSyncTasks?: () => void;
}) {
  const { tasks } = workspace;
  const [selectedId, setSelectedId] = useState<string | null>(tasks[0]?.id ?? null);

  const unsynced = workspace.spec_changes.filter((c) => !c.synced);

  if (tasks.length === 0) {
    return <p className="p-6 text-text-3">This project has no tasks yet.</p>;
  }

  const selected = tasks.find((t) => t.id === selectedId) ?? tasks[0];

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      {unsynced.length > 0 && <UnsyncedBanner changes={unsynced} onSyncTasks={onSyncTasks} />}

      <div className="grid min-h-0 grid-cols-[var(--sidepanel-w)_minmax(0,1fr)]">
        <nav
          aria-label="tasks"
          data-testid="task-list"
          className="overflow-auto border-r border-border p-1.5"
        >
          <h4 className="mx-2 mt-2.5 mb-1 text-xs font-medium text-text-3">
            {tasks.length} tasks · execution order
          </h4>
          {tasks.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              active={t.id === selected.id}
              onSelect={() => setSelectedId(t.id)}
            />
          ))}
        </nav>

        <TaskDetails task={selected} />
      </div>
    </div>
  );
}
