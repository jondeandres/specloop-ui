import { GitPullRequest } from "lucide-react";

import { StatusIcon, StatusPill } from "../components/status/StatusPill";
import { STATUS_LABEL, statusKeyForSignal } from "../components/status/statusMap";
import type { StatusKey } from "../components/status/statusMap";
import type { SpecChange } from "../ipc/types/SpecChange";
import type { StatusSummary } from "../ipc/types/StatusSummary";

/**
 * The counts rows, in the display order of the prototype's status panel: the
 * progress states first, then the terminal ones. `other` (an unknown status) is
 * folded into nothing here — it never appears in a well-formed workspace and the
 * panel mirrors the prototype, which has no row for it.
 */
const COUNT_ORDER: { key: StatusKey; field: keyof StatusSummary["counts"] }[] = [
  { key: "done", field: "done" },
  { key: "in_progress", field: "in_progress" },
  { key: "todo", field: "todo" },
  { key: "blocked", field: "blocked" },
  { key: "checkpoint", field: "checkpoint" },
  { key: "obsolete", field: "obsolete" },
];

/** A section heading in the panel (prototype `.side h4`). */
function Heading({ children }: { children: string }) {
  return (
    <h4 className="mb-2 mt-[18px] text-xs font-medium text-text-3 first:mt-0">{children}</h4>
  );
}

/** The muted "nothing here" line used by several sections. */
function Empty({ children }: { children: string }) {
  return <p className="m-0 text-text-3">{children}</p>;
}

/**
 * The Implementation status panel (R10, prototype S7b/S7e `status-panel`). A
 * read-only summary of `tasks/progress.yaml` + `docs/spec-changes.yaml`, computed
 * by the Rust reader (`workspace.summary`) so it stays in sync with the files
 * (R11). Sections, in order: overall progress (done / total, obsolete excluded)
 * with a bar, task counts by status, the last loop signal + reason, "Needs you"
 * (blocked tasks and open questions), pending (unsynced) spec changes and, once
 * the run is finalized, the pull requests.
 */
export default function StatusPanel({
  summary,
  specChanges,
  questionPending = null,
}: {
  summary: StatusSummary;
  /** All spec changes; the unsynced ones are shown as pending (id + summary). */
  specChanges: SpecChange[];
  /** A live run question waiting for the user (prototype S7c), shown under Needs you. */
  questionPending?: { task: string | null; header: string | null } | null;
}) {
  const { done, total, counts, last_signal, last_reason, open_questions, pull_requests } = summary;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const blocked = counts.blocked;
  const pending = specChanges.filter((c) => !c.synced);
  const needsYou = blocked > 0 || open_questions.length > 0;

  return (
    <aside
      data-testid="status-panel"
      className="overflow-auto border-l border-border bg-bg-subtle p-4"
    >
      <Heading>Progress</Heading>
      <div data-testid="status-progress" className="text-2xl font-semibold tabular-nums tracking-tight">
        {done}{" "}
        <small className="text-sm font-normal tracking-normal text-text-3">
          / {total} done · obsolete excluded
        </small>
      </div>
      <div className="my-2 mb-3 h-1.5 overflow-hidden rounded-sm bg-bg-muted">
        <i
          className="block h-full rounded-sm bg-st-done"
          style={{ width: `${pct}%` }}
          data-testid="status-progress-bar"
        />
      </div>

      <div className="grid gap-0.5">
        {COUNT_ORDER.map(({ key, field }) => (
          <div
            key={key}
            data-testid="status-count"
            data-status={key}
            className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-1.5 py-0.5"
          >
            <StatusIcon status={key} />
            <span className="text-sm">{STATUS_LABEL[key]}</span>
            <b className="font-medium tabular-nums">{counts[field]}</b>
          </div>
        ))}
      </div>

      <Heading>Last loop signal</Heading>
      {last_signal ? (
        <div data-testid="status-signal" className="rounded-lg border border-border bg-bg p-2.5">
          <StatusPill status={statusKeyForSignal(last_signal)} label={last_signal} />
          {last_reason ? <p className="m-0 mt-1 text-sm text-text-2">{last_reason}</p> : null}
        </div>
      ) : (
        <Empty>None yet.</Empty>
      )}

      <Heading>Needs you</Heading>
      {questionPending ? (
        <div
          data-testid="status-question-pending"
          className="mb-2 rounded-lg border border-border bg-bg p-2.5"
        >
          <div className="flex items-center gap-2">
            <StatusIcon status="waiting" />
            <b className="text-sm font-medium">Question pending</b>
          </div>
          {questionPending.task || questionPending.header ? (
            <p className="m-0 mt-1 text-sm text-text-2">
              {[questionPending.task, questionPending.header].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
      ) : null}
      {needsYou ? (
        <div data-testid="status-needs-you" className="rounded-lg border border-border bg-bg p-2.5">
          <div className="flex items-center gap-2">
            <StatusIcon status="blocked" />
            <b className="text-sm font-medium">
              {[
                blocked > 0 ? `${blocked} blocked task${blocked === 1 ? "" : "s"}` : null,
                open_questions.length > 0
                  ? `${open_questions.length} open question${open_questions.length === 1 ? "" : "s"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </b>
          </div>
          {open_questions.length > 0 ? (
            <p className="m-0 mt-1 font-mono text-sm text-text-2">
              {open_questions.map((q) => q.id).join(", ")}
            </p>
          ) : null}
        </div>
      ) : questionPending ? null : (
        <Empty>Nothing: no blocked tasks or open questions.</Empty>
      )}

      <Heading>Pending spec changes</Heading>
      {pending.length > 0 ? (
        <div className="grid gap-2">
          {pending.map((c) => (
            <div
              key={c.id}
              data-testid="status-pending-change"
              data-id={c.id}
              className="rounded-lg border border-border bg-bg p-2.5"
            >
              <div className="flex items-center gap-2">
                <StatusIcon status="waiting" />
                <b className="font-mono text-sm font-medium">{c.id}</b>
                <span className="text-text-2">not synced</span>
              </div>
              {c.summary ? <p className="m-0 mt-1 text-sm text-text-2">{c.summary}</p> : null}
            </div>
          ))}
        </div>
      ) : (
        <Empty>None.</Empty>
      )}

      <Heading>Pull requests</Heading>
      {pull_requests.length > 0 ? (
        <div className="grid">
          {pull_requests.map((pr) => (
            <div
              key={`${pr.repo}:${pr.url}`}
              data-testid="status-pr"
              className="flex items-center gap-2 py-1.5"
            >
              <GitPullRequest size={14} className="text-st-done" />
              <div className="min-w-0">
                <b className="font-medium">{pr.repo}</b>
                <div className="break-words font-mono text-[11px] text-text-3">{pr.url}</div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty>Opened at the end of the run.</Empty>
      )}
    </aside>
  );
}
