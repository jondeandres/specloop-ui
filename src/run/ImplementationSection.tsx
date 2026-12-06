import {
  ChevronRight,
  CircleHelp,
  CornerDownRight,
  FileEdit,
  GitCommit,
  MessageSquare,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import AgentQuestion from "../components/AgentQuestion";
import { StatusIcon } from "../components/status/StatusPill";
import { statusKeyForTask } from "../components/status/statusMap";
import { endState, runBanner, runControl } from "./control";
import StatusPanel from "./StatusPanel";
import type { FeedEntry } from "../ipc/client";
import type { Task } from "../ipc/types/Task";
import type { OpenQuestion } from "../ipc/types/OpenQuestion";
import type { LoopSignal } from "../ipc/types/LoopSignal";
import type { SpecChange } from "../ipc/types/SpecChange";
import type { StatusSummary } from "../ipc/types/StatusSummary";
import type { StatusKey } from "../components/status/statusMap";
import type { RunState } from "./useRun";
import type { RunEnded } from "./control";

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

/** Literal `text-st-*` class per status key, for the strip's mono id. */
const STRIP_FG: Record<StatusKey, string> = {
  todo: "text-st-todo",
  in_progress: "text-st-progress",
  done: "text-st-done",
  blocked: "text-st-blocked",
  waiting: "text-st-waiting",
  checkpoint: "text-st-checkpoint",
  obsolete: "text-st-obsolete",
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

/**
 * True for a feed line that reports a failure: "Validator: FAIL", a command with
 * failed tests ("Ran …: 1 failed") or that failed outright ("Committed … (failed)").
 */
export function isFailedEntry(entry: FeedEntry): boolean {
  if (entry.kind === "validator") return /:\s*FAIL\b/.test(entry.text);
  if (entry.kind === "run" || entry.kind === "commit") return /\bfailed\b/i.test(entry.text);
  return false;
}

/** A feed-entry line as a `<details>` (collapsed by default; expands to `detail`). */
function Entry({ entry }: { entry: FeedEntry }) {
  const Icon = KIND_ICON[entry.kind] ?? Wrench;
  // Failures use the status map's error visual (blocked icon + colour, prototype S7b).
  const failed = isFailedEntry(entry);
  return (
    <details
      data-testid="feed-entry"
      className="rounded-md"
      data-kind={entry.kind}
      data-failed={failed ? "true" : undefined}
    >
      <summary className="grid cursor-pointer list-none grid-cols-[16px_minmax(0,1fr)_44px] items-center gap-2 rounded-md px-1.5 py-1 hover:bg-bg-subtle [&::-webkit-details-marker]:hidden">
        {failed ? <StatusIcon status="blocked" /> : <Icon size={14} className="text-text-3" />}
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
    <details
      className="mt-3"
      open={expanded}
      data-testid="feed-group"
      data-task={taskId}
      data-status={statusKey}
    >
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
  onSyncTasks,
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
  /** Send `/specloop:tasks-sync` (the empty state's Sync tasks, prototype S7a). */
  onSyncTasks?: () => void;
}) {
  const active = state.phase === "running" || state.phase === "waiting";
  // The end state: this session's finished run, else the persisted stop signal
  // (so re-opening a BLOCKED / DONE project shows it, prototype S7d/S7e).
  const end = active ? null : endState(state.ended, lastSignal, summary?.last_reason ?? null);
  const banner = end ? runBanner(end) : null;
  const panelSummary = summary ?? EMPTY_SUMMARY;
  const groups = groupFeed(state.feed);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const current = state.currentTask ? byId.get(state.currentTask) : undefined;
  const hasFeed = state.feed.length > 0;
  const q = state.runQuestion;
  // Offer "Resolve" once a run left the project blocked / needing a human and
  // there are recorded open questions — but not while a run (or an unblock
  // session) is in flight. The last signal is carried by the end banner.
  // The blocked state comes from this run's end banner if it just ended, else
  // from the persisted last signal in progress.yaml (so re-opening a blocked
  // project still shows the open questions and Resolve, prototype S7d).
  const blockedSignal = state.ended?.signal ?? lastSignal;
  const canResolve =
    !active &&
    openQuestions.length > 0 &&
    (blockedSignal === "BLOCKED" || blockedSignal === "NEEDS_HUMAN");

  // Start unavailable while idle (prototype S7a): the amber banner with the
  // reason, unless an end banner already explains the stopped state.
  const control =
    !active && summary
      ? runControl({
          done: summary.done,
          total: summary.total,
          unsyncedChanges: summary.unsynced_changes,
          lastSignal: summary.last_signal,
          externalLockHolder: state.externalLockHolder,
          openQuestions: summary.open_questions.length,
        })
      : null;
  const unavailable = !banner && control && !control.enabled ? control.reason : null;

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      {/* Full-width banners above feed + status panel (prototype S7a/S7d/S7e). */}
      {banner ? (
        <div
          role={end?.error ? "alert" : "status"}
          data-testid="loop-stopped"
          data-status={banner.key}
          className={`flex items-center gap-2.5 border-b border-border px-4 py-2 text-sm ${BANNER_BG[banner.key]}`}
        >
          <StatusIcon status={banner.key} />
          <p className="m-0">
            <b className="font-semibold">{banner.title}</b> {banner.detail}
          </p>
        </div>
      ) : unavailable ? (
        <div
          role="status"
          data-testid="start-unavailable"
          className="flex items-center gap-2.5 border-b border-border bg-st-waiting-bg px-4 py-2 text-sm"
        >
          <StatusIcon status="waiting" />
          <p className="m-0">
            <b className="font-semibold">Start is unavailable:</b> {unavailable}
          </p>
        </div>
      ) : (
        <div />
      )}

      <div
        data-testid="impl-body"
        className="grid min-h-0 grid-cols-[minmax(0,1fr)_var(--sidepanel-w)]"
      >
      {/* The feed column (current-task strip, feed + question area). */}
      <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      <CurrentTask
        state={state}
        end={end}
        current={current}
        tasks={tasks}
        summary={panelSummary}
        waiting={q !== null}
      />

      {/* The feed column: the activity feed (or empty state), then the pinned
          question / open-questions area at the bottom (prototype S7c/S7d). */}
      <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]">
        {hasFeed ? (
          <div data-testid="activity-feed" tabIndex={0} className="overflow-auto px-5 pb-5 pt-2">
            {groups.map((g, i) => {
              const task = byId.get(g.taskId);
              // The last group is the live/current one; earlier groups collapse.
              const expanded = i === groups.length - 1;
              // The current task's group reads in progress while a run is live.
              const statusKey: StatusKey =
                (expanded && active) || !task ? "in_progress" : statusKeyForTask(task.status);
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
          <div data-testid="feed-empty" className="grid place-items-center p-10 text-center text-text-2">
            <div className="max-w-[380px]">
              <div className="mx-auto grid size-11 place-items-center rounded-lg bg-bg-muted text-text-3">
                <Play size={18} aria-hidden="true" />
              </div>
              <h3 className="mb-1 mt-3 text-lg font-semibold text-text">No runs yet</h3>
              <p className="m-0 mb-4">
                Start runs the loop: one task per iteration, each validated by an independent agent.
                The activity feed appears here.
              </p>
              {panelSummary.unsynced_changes > 0 ? (
                <button type="button" data-testid="sync-tasks" className="btn btn-pri" onClick={onSyncTasks}>
                  <RefreshCw size={14} aria-hidden="true" />
                  Sync tasks
                </button>
              ) : null}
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

      <StatusPanel
        summary={panelSummary}
        specChanges={specChanges}
        questionPending={
          q ? { task: state.currentTask, header: q.questions[0]?.header ?? null } : null
        }
      />
      </div>
    </div>
  );
}

/**
 * The current-task strip (prototype `current-task`): the live task while a run
 * is going (amber "waiting" while a question waits, S7c); after a BLOCKED stop
 * the blocked task (S7d); after DONE the finished summary (S7e); otherwise the
 * task the last run worked on.
 */
function CurrentTask({
  state,
  end,
  current,
  tasks,
  summary,
  waiting,
}: {
  state: RunState;
  end: RunEnded | null;
  current: Task | undefined;
  tasks: Task[];
  summary: StatusSummary;
  waiting: boolean;
}) {
  let strip: { status: StatusKey; id: string; title: string; sub: string } | null = null;
  if (end?.signal === "DONE") {
    const prs = summary.pull_requests.length;
    strip = {
      status: "done",
      id: "DONE",
      title: `All ${summary.total} tasks done${prs > 0 ? " · pull requests opened" : ""}`,
      sub: end.reason,
    };
  } else if (end?.signal === "BLOCKED" && tasks.some((t) => t.status === "blocked")) {
    const t = tasks.find((x) => x.status === "blocked")!;
    strip = {
      status: "blocked",
      id: t.id,
      title: t.title,
      sub: `Blocked · ${t.attempts} ${t.attempts === 1 ? "attempt" : "attempts"}`,
    };
  } else if (state.currentTask) {
    const live = state.phase === "running" || state.phase === "waiting";
    strip = {
      status: waiting ? "waiting" : live ? "in_progress" : current ? statusKeyForTask(current.status) : "in_progress",
      id: state.currentTask,
      title: current?.title ?? "Task in progress",
      sub: waiting
        ? "Waiting for your answer"
        : state.phase === "waiting"
          ? "Waiting"
          : state.phase === "running"
            ? `Iteration ${state.iteration ?? 1}`
            : "Last run",
    };
  }
  if (!strip) return <div />;
  return (
    <div
      data-testid="current-task"
      data-status={strip.status}
      className="flex items-center gap-3 border-b border-border px-5 py-3.5"
    >
      <StatusIcon status={strip.status} />
      <span className={`font-mono text-lg font-semibold ${STRIP_FG[strip.status]}`}>{strip.id}</span>
      <div className="min-w-0">
        <h3 className="m-0 truncate text-lg font-semibold">{strip.title}</h3>
        {strip.sub ? <small className="text-text-3">{strip.sub}</small> : null}
      </div>
      <span className="flex-1" />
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
