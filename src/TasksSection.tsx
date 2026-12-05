import { useState } from "react";

import type { Task } from "./ipc/types/Task";
import type { TaskStatus } from "./ipc/types/TaskStatus";
import type { Workspace } from "./ipc/types/Workspace";

/** A distinct colour per status so the sidebar is scannable (R6, criterion 1).
    Every value is a design token (tokens.css), so the badges follow the theme and
    the raw-colour scan stays clean; `other` falls back to a neutral text tone. */
const STATUS_COLOR: Record<TaskStatus, string> = {
  todo: "var(--st-todo)",
  in_progress: "var(--st-progress)",
  done: "var(--st-done)",
  blocked: "var(--st-blocked)",
  obsolete: "var(--st-obsolete)",
  checkpoint: "var(--st-checkpoint)",
  other: "var(--text-3)",
};

/** Human label for a status, e.g. `in_progress` → "in progress". */
function statusLabel(status: TaskStatus): string {
  return status.replace(/_/g, " ");
}

/** A small coloured badge showing a task's status. */
function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span
      data-testid="task-status"
      style={{
        backgroundColor: STATUS_COLOR[status],
        color: "white",
        borderRadius: 4,
        padding: "0.1rem 0.4rem",
        fontSize: "0.7rem",
        textTransform: "uppercase",
        letterSpacing: "0.03em",
        whiteSpace: "nowrap",
      }}
    >
      {statusLabel(status)}
    </span>
  );
}

/** One labelled block of task detail; omitted by the caller when empty. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: "1.25rem" }}>
      <h3 style={{ margin: "0 0 0.4rem", fontSize: "0.8rem", textTransform: "uppercase", color: "var(--text-3)" }}>
        {label}
      </h3>
      {children}
    </section>
  );
}

/** The details pane for the selected task: every field R6 lists. */
function TaskDetails({ task }: { task: Task }) {
  return (
    <div aria-label="task details" style={{ flex: 1, minWidth: 0 }}>
      <header style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "1rem" }}>
        <h2 style={{ margin: 0 }}>
          {task.id} — {task.title}
        </h2>
        <StatusBadge status={task.status} />
      </header>

      {task.description && (
        <Field label="Description">
          <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{task.description}</p>
        </Field>
      )}

      <Field label="Requirements covered">
        {task.covers.length > 0 ? (
          <span>{task.covers.join(", ")}</span>
        ) : (
          <span style={{ color: "var(--text-3)" }}>none</span>
        )}
      </Field>

      <Field label="Acceptance criteria">
        {task.acceptance_criteria.length > 0 ? (
          <ul style={{ margin: 0, paddingLeft: "1.2rem" }}>
            {task.acceptance_criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        ) : (
          <span style={{ color: "var(--text-3)" }}>none</span>
        )}
      </Field>

      <Field label="Validation">
        {task.validation.length > 0 ? (
          <ul style={{ margin: 0, paddingLeft: "1.2rem" }}>
            {task.validation.map((v, i) => (
              <li key={i}>
                {v.name}: <code style={{ fontSize: "0.85rem" }}>{v.run}</code>
              </li>
            ))}
          </ul>
        ) : (
          <span style={{ color: "var(--text-3)" }}>none</span>
        )}
      </Field>

      <Field label="Notes">
        {task.notes.length > 0 ? (
          <ul style={{ margin: 0, paddingLeft: "1.2rem" }}>
            {task.notes.map((n, i) => (
              <li key={i} style={{ marginBottom: "0.5rem" }}>
                <span style={{ color: "var(--text-3)", fontSize: "0.8rem" }}>
                  {[n.date, n.kind].filter(Boolean).join(" · ")}
                </span>
                {n.text && <div style={{ whiteSpace: "pre-wrap" }}>{n.text}</div>}
              </li>
            ))}
          </ul>
        ) : (
          <span style={{ color: "var(--text-3)" }}>none</span>
        )}
      </Field>
    </div>
  );
}

/**
 * R6 — the Tasks section: a read-only view of the project's tasks. A sidebar
 * lists every task in execution order with its ID, title and a colour-coded
 * status; selecting one shows its full detail. There are no edit controls — a
 * note explains tasks change through the spec — and a banner appears when
 * `docs/spec-changes.yaml` has unsynced changes (its "Sync tasks" action is
 * wired in a later task, so here it is present but disabled).
 */
export default function TasksSection({ workspace }: { workspace: Workspace }) {
  const { tasks } = workspace;
  const [selectedId, setSelectedId] = useState<string | null>(tasks[0]?.id ?? null);

  if (tasks.length === 0) {
    return <p style={{ color: "var(--text-3)" }}>This project has no tasks yet.</p>;
  }

  const selected = tasks.find((t) => t.id === selectedId) ?? tasks[0];
  const hasUnsynced = workspace.summary.unsynced_changes > 0;

  return (
    <div>
      {hasUnsynced && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "1rem",
            background: "var(--st-waiting-bg)",
            border: "1px solid var(--st-waiting)",
            borderRadius: 6,
            padding: "0.6rem 0.9rem",
            marginBottom: "1rem",
          }}
        >
          <span style={{ flex: 1 }}>
            The spec has {workspace.summary.unsynced_changes} change
            {workspace.summary.unsynced_changes === 1 ? "" : "s"} not yet reflected in the tasks.
          </span>
          <button disabled title="Available from the Plan section (coming soon)">
            Sync tasks
          </button>
        </div>
      )}

      <p style={{ color: "var(--text-3)", fontSize: "0.85rem", margin: "0 0 1rem" }}>
        Tasks are read-only here; they change through the spec.
      </p>

      <div style={{ display: "flex", gap: "1.5rem", alignItems: "flex-start" }}>
        <nav
          aria-label="tasks"
          style={{ flex: "0 0 16rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}
        >
          {tasks.map((t) => {
            const active = t.id === selected.id;
            return (
              <button
                key={t.id}
                onClick={() => setSelectedId(t.id)}
                aria-current={active ? "true" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  textAlign: "left",
                  padding: "0.5rem 0.6rem",
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                  borderRadius: 6,
                  background: active ? "var(--accent-subtle)" : "var(--bg)",
                  cursor: "pointer",
                  font: "inherit",
                }}
              >
                <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--text-3)" }}>{t.id}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {t.title}
                </span>
                <StatusBadge status={t.status} />
              </button>
            );
          })}
        </nav>

        <TaskDetails task={selected} />
      </div>
    </div>
  );
}
