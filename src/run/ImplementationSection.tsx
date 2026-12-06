import {
  ChevronRight,
  CircleHelp,
  CornerDownRight,
  FileEdit,
  GitCommit,
  MessageSquare,
  Play,
  ShieldCheck,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import AgentQuestion from "../components/AgentQuestion";
import { StatusIcon } from "../components/status/StatusPill";
import { statusKeyForTask } from "../components/status/statusMap";
import { runBanner } from "./control";
import StatusPanel from "./StatusPanel";
import type { FeedEntry } from "../ipc/client";
import type { Task } from "../ipc/types/Task";
import type { OpenQuestion } from "../ipc/types/OpenQuestion";
import type { LoopSignal } from "../ipc/types/LoopSignal";
import type { SpecChange } from "../ipc/types/SpecChange";
import type { StatusSummary } from "../ipc/types/StatusSummary";
import type { StatusKey } from "../components/status/statusMap";
import type { RunState } from "./useRun";

/**
 * Literal `bg-st-*-bg` tint class per status key — written out so Tailwind emits
 * them (a template-interpolated class name would not be in the generated CSS).
 */
const BANNER_BG: Record<StatusKey, string> = {
  todo: "bg-st-todo-bg",
  in_progress: "bg-st-progress-bg",
  done: "bg-st-done-bg",
  blocked: "bg-st-blocked-bg",
  waiting: "bg-st-waiting-bg",
  checkpoint: "bg-st-checkpoint-bg",
  obsolete: "bg-st-obsolete-bg",
};

/** The icon for each feed-entry kind (prototype S7b). */
const KIND_ICON: Record<string, LucideIcon> = {
  edit: FileEdit,
  run: Terminal,
  validator: ShieldCheck,
  commit: GitCommit,
  status: MessageSquare,
  say: MessageSquare,
  question: CircleHelp,
  answer: CornerDownRight,
  tool: Wrench,
};

/** An empty status summary, shown while the workspace is still loading. */
const EMPTY_SUMMARY: StatusSummary = {
  counts: { todo: 0, in_progress: 0, done: 0, blocked: 0, obsolete: 0, checkpoint: 0, other: 0 },
  done: 0,
  total: 0,
  current_task: null,
  last_signal: null,
  last_reason: null,
  open_questions: [],
  unsynced_changes: 0,
  pull_requests: [],
};

/** `HH:MM` from an ISO timestamp, for the feed's time column. */
function clock(at: string): string {
  const t = at.match(/T(\d{2}:\d{2})/);
  if (t) return t[1];
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(11, 16);
}

/** A feed-entry line as a `<details>` (collapsed by default; expands to `detail`). */
function Entry({ entry }: { entry: FeedEntry }) {
  const Icon = KIND_ICON[entry.kind] ?? Wrench;
  return (
    <details data-testid="feed-entry" className="rounded-md" data-kind={entry.kind}>
      <summary className="grid cursor-pointer list-none grid-cols-[16px_minmax(0,1fr)_44px] items-center gap-2 rounded-md px-1.5 py-1 hover:bg-bg-subtle [&::-webkit-details-marker]:hidden">
        <Icon size={14} className="text-text-3" />
        <span className="truncate text-sm">{entry.text}</span>
        <span className="text-right font-mono text-[11px] tabular-nums text-text-3">
          {clock(entry.at)}
        </span>
      </summary>
      {entry.detail ? (
        <pre className="mx-1.5 mb-2 ml-[30px] mt-1 whitespace-pre-wrap rounded-md bg-bg-muted px-2.5 py-2 font-mono text-xs leading-relaxed text-text-2">
          {entry.detail}
        </pre>
      ) : null}
    </details>
  );
}

/** One task's group of feed entries. Earlier groups collapse to a one-line summary. */
function Group({
  taskId,
  title,
  statusKey,
  entries,
  expanded,
}: {
  taskId: string;
  title: string;
  statusKey: StatusKey;
  entries: FeedEntry[];
  expanded: boolean;
}) {
  const span = timeSpan(entries);
  return (
    <details className="mt-3" open={expanded} data-testid="feed-group" data-task={taskId}>
      <summary className="flex cursor-pointer list-none items-center gap-2 py-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <StatusIcon status={statusKey} />
        <span className="font-mono text-xs text-text-3">{taskId || "—"}</span>
        <span className="truncate">{title}</span>
        <span className="flex-1" />
        {!expanded ? (
          <span className="text-xs text-text-3">
            {entries.length} {entries.length === 1 ? "entry" : "entries"}
            {span ? ` · ${span}` : ""}
          </span>
        ) : null}
        <ChevronRight size={14} className="text-text-3" />
      </summary>
      <div className="ml-[7px] border-l border-border pl-3.5">
        {entries.map((e) => (
          <Entry key={e.id} entry={e} />
        ))}
      </div>
    </details>
  );
}

/** "14:02–14:31" from a group's entries (blank if no times). */
function timeSpan(entries: FeedEntry[]): string {
  const times = entries.map((e) => clock(e.at)).filter(Boolean);
  if (times.length === 0) return "";
  const first = times[0];
  const last = times[times.length - 1];
  return first === last ? first : `${first}–${last}`;
}

/** Group feed entries by (run, task) in order; keep each group's first index. */
interface FeedGroup {
  key: string;
  taskId: string;
  entries: FeedEntry[];
}
function groupFeed(feed: FeedEntry[]): FeedGroup[] {
  const groups: FeedGroup[] = [];
  for (const entry of feed) {
    const key = `${entry.run_seq}:${entry.task}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else groups.push({ key, taskId: entry.task, entries: [entry] });
  }
  return groups;
}

/**
 * The Implementation section body (R7/R8/R9). Run *control* lives in the header
 * (RunControlHeader). This renders the end-of-run banner (prototype S7d/S7e
 * `loop-stopped`, coloured per signal), the current-task strip (prototype S7b
 * `current-task`), the condensed activity feed (`activity-feed`, grouped by task
 * with earlier groups collapsed), and the R9 question surfaces:
 *   - a live mid-run `AskUserQuestion` pinned at the bottom of the feed column
 *     (prototype S7c); answering it continues the run, and the Q/A land in the
 *     feed (the sidecar emits them as `question`/`answer` feed entries);
 *   - after BLOCKED / NEEDS_HUMAN, the open questions from `tasks/progress.yaml`
 *     as cards with a "Resolve" button that starts an unblock session (S7d).
 * The feed is loaded from SQLite on open and appended live as a run streams (R8).
 *
 * To the right sits the project status panel (R10, prototype S7b/S7e), a
 * read-only summary of `tasks/progress.yaml` + `docs/spec-changes.yaml`.
 */
export default function ImplementationSection({
  state,
  tasks,
  summary,
  specChanges = [],
  openQuestions = [],
  lastSignal = null,
  onAnswer,
  onResolve,
}: {
  state: RunState;
  tasks: Task[];
  /** The computed status summary for the right-hand panel (R10); null while loading. */
  summary: StatusSummary | null;
  /** All spec changes; the panel shows the unsynced ones as pending (R10). */
  specChanges?: SpecChange[];
  /** Open questions from `tasks/progress.yaml` (R9, S7d), unresolved only. */
  openQuestions?: OpenQuestion[];
  /** The persisted last loop signal from `progress.yaml`, for the Resolve gate. */
  lastSignal?: LoopSignal | null;
  /** Answer a live mid-run question (R9, S7c). */
  onAnswer?: (id: string, answers: Record<string, string>) => void;
  /** Start an unblock session to resolve the open questions (R9, S7d). */
  onResolve?: () => void;
}) {
  const banner = state.ended ? runBanner(state.ended) : null;
  const panelSummary = summary ?? EMPTY_SUMMARY;
  const groups = groupFeed(state.feed);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const current = state.currentTask ? byId.get(state.currentTask) : undefined;
  const hasFeed = state.feed.length > 0;
  const q = state.runQuestion;
  // Offer "Resolve" once a run left the project blocked / needing a human and
  // there are recorded open questions — but not while a run (or an unblock
  // session) is in flight. The last signal is carried by the end banner.
  const active = state.phase === "running" || state.phase === "waiting";
  // The blocked state comes from this run's end banner if it just ended, else
  // from the persisted last signal in progress.yaml (so re-opening a blocked
  // project still shows the open questions and Resolve, prototype S7d).
  const blockedSignal = state.ended?.signal ?? lastSignal;
  const canResolve =
    !active &&
    openQuestions.length > 0 &&
    (blockedSignal === "BLOCKED" || blockedSignal === "NEEDS_HUMAN");

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_var(--sidepanel-w)]">
      {/* The feed column (banner, current-task strip, feed + question area). */}
      <div className="grid h-full min-h-0 grid-rows-[auto_auto_minmax(0,1fr)]">
      {banner ? (
        <div
          role={state.ended?.error ? "alert" : "status"}
          data-testid="loop-stopped"
          className={`flex items-center gap-2.5 border-b border-border px-4 py-2 text-sm ${BANNER_BG[banner.key]}`}
        >
          <StatusIcon status={banner.key} />
          <p className="m-0">
            <b className="font-semibold">{banner.title}</b> {banner.detail}
          </p>
        </div>
      ) : (
        <div />
      )}

      {/* Current task strip (R8, prototype S7b). */}
      {state.currentTask ? (
        <div
          data-testid="current-task"
          className="flex items-center gap-3 border-b border-border px-5 py-3.5"
        >
          <StatusIcon status={state.phase === "running" || state.phase === "waiting" ? "in_progress" : current ? statusKeyForTask(current.status) : "in_progress"} />
          <span className="font-mono text-lg font-semibold text-st-progress">{state.currentTask}</span>
          <div className="min-w-0">
            <h3 className="m-0 truncate text-lg font-semibold">
              {current?.title ?? "Task in progress"}
            </h3>
            <small className="text-text-3">
              {state.phase === "waiting"
                ? "Waiting for you"
                : state.phase === "running"
                  ? `Iteration ${state.iteration ?? 1}`
                  : "Last run"}
            </small>
          </div>
          <span className="flex-1" />
        </div>
      ) : (
        <div />
      )}

      {/* The feed column: the activity feed (or empty state), then the pinned
          question / open-questions area at the bottom (prototype S7c/S7d). */}
      <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]">
        {hasFeed ? (
          <div data-testid="activity-feed" tabIndex={0} className="overflow-auto px-5 pb-5 pt-2">
            {groups.map((g, i) => {
              const task = byId.get(g.taskId);
              const statusKey: StatusKey = task ? statusKeyForTask(task.status) : "in_progress";
              // The last group is the live/current one; earlier groups collapse.
              const expanded = i === groups.length - 1;
              return (
                <Group
                  key={g.key}
                  taskId={g.taskId}
                  title={task?.title ?? "Task"}
                  statusKey={statusKey}
                  entries={g.entries}
                  expanded={expanded}
                />
              );
            })}
          </div>
        ) : (
          <div className="grid place-items-center p-10 text-center text-text-3">
            <div className="max-w-sm">
              <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-bg-2 text-text-2">
                <Play size={18} aria-hidden="true" />
              </div>
              <p className="m-0">
                Start runs the loop from the project header: one task per iteration, each validated
                by an independent agent. The activity feed appears here.
              </p>
            </div>
          </div>
        )}

        {/* A live mid-run question, pinned at the bottom of the feed (S7c). */}
        {q ? (
          <div data-testid="run-question" className="border-t border-border bg-bg-subtle p-4">
            <AgentQuestion questions={q.questions} onAnswer={(answers) => onAnswer?.(q.id, answers)} />
          </div>
        ) : canResolve ? (
          <OpenQuestions questions={openQuestions} resolving={state.resolving} onResolve={onResolve} />
        ) : null}
      </div>
      </div>

      <StatusPanel summary={panelSummary} specChanges={specChanges} />
    </div>
  );
}

/**
 * The open questions from `tasks/progress.yaml` after a BLOCKED / NEEDS_HUMAN run
 * (prototype S7d): each as a card with its id, kind, task, question, context and
 * plain options with the recommendation marked. "Resolve" runs `/specloop:unblock`
 * so the user answers them in the same bottom area (its questions arrive as S7c
 * cards). While the unblock session runs, the button reads "Resolving…".
 */
function OpenQuestions({
  questions,
  resolving,
  onResolve,
}: {
  questions: OpenQuestion[];
  resolving: boolean;
  onResolve?: () => void;
}) {
  return (
    <div data-testid="open-questions" className="border-t border-border bg-bg-subtle p-4">
      <div className="mb-2.5 flex items-center gap-2">
        <CircleHelp size={15} className="text-st-blocked" />
        <b className="text-sm font-semibold">
          {questions.length} open {questions.length === 1 ? "question" : "questions"}
        </b>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="resolve-start"
          className="btn btn-pri"
          disabled={resolving}
          onClick={onResolve}
        >
          {resolving ? "Resolving…" : "Resolve"}
        </button>
      </div>
      <div className="grid gap-2.5">
        {questions.map((oq) => (
          <OpenQuestionCard key={oq.id} q={oq} />
        ))}
      </div>
    </div>
  );
}

/** One open-question card (prototype S7d): id, kind/task meta, question, context, options. */
function OpenQuestionCard({ q }: { q: OpenQuestion }) {
  const meta = [q.kind, q.task ? `task ${q.task}` : null].filter(Boolean).join(" · ");
  return (
    <div data-testid="open-question" data-id={q.id} className="rounded-lg border border-border bg-bg p-3">
      <div className="mb-1 flex items-center gap-2 text-xs text-text-3">
        <span className="font-mono">{q.id}</span>
        {meta ? <span>{meta}</span> : null}
      </div>
      <p className="m-0 mb-1.5 text-md font-medium">{q.question}</p>
      {q.context ? <p className="m-0 mb-2 whitespace-pre-wrap text-sm text-text-2">{q.context}</p> : null}
      {q.options.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0">
          {q.options.map((opt, i) => {
            // The recommendation is marked plainly (prototype S7d): matched by the
            // recorded `recommendation` text (trimmed, case-insensitive).
            const recommended =
              q.recommendation != null &&
              opt.trim().toLowerCase() === q.recommendation.trim().toLowerCase();
            return (
              <li
                key={i}
                data-testid="open-question-option"
                data-recommended={recommended ? "true" : undefined}
                className={[
                  "rounded-md border px-2.5 py-1.5 text-sm",
                  recommended ? "border-accent bg-accent-subtle" : "border-border",
                ].join(" ")}
              >
                {opt}
                {recommended ? (
                  <span className="ml-2 rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-fg">
                    Recommended
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
