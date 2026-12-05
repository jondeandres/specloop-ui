import {
  ChevronRight,
  FileEdit,
  GitCommit,
  MessageSquare,
  Play,
  ShieldCheck,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { StatusIcon } from "../components/status/StatusPill";
import { statusKeyForTask } from "../components/status/statusMap";
import { runBanner } from "./control";
import type { FeedEntry } from "../ipc/client";
import type { Task } from "../ipc/types/Task";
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
const KIND_ICON: Record<FeedEntry["kind"], LucideIcon> = {
  edit: FileEdit,
  run: Terminal,
  validator: ShieldCheck,
  commit: GitCommit,
  status: MessageSquare,
  say: MessageSquare,
  tool: Wrench,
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
 * The Implementation section body (R7/R8). Run *control* lives in the header
 * (RunControlHeader). This renders the end-of-run banner (prototype S7d/S7e
 * `loop-stopped`, coloured per signal), the current-task strip (prototype S7b
 * `current-task`) and the condensed activity feed (`activity-feed`), grouped by
 * task with earlier groups collapsed to a one-line summary. The feed is loaded
 * from SQLite on open and appended live as a run streams (R8).
 */
export default function ImplementationSection({
  state,
  tasks,
}: {
  state: RunState;
  tasks: Task[];
}) {
  const banner = state.ended ? runBanner(state.ended) : null;
  const groups = groupFeed(state.feed);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const current = state.currentTask ? byId.get(state.currentTask) : undefined;
  const hasFeed = state.feed.length > 0;

  return (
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
                ? "Waiting"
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
              Start runs the loop from the project header: one task per iteration, each validated by
              an independent agent. The activity feed appears here.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
