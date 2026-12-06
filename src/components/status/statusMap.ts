// The status visual map (R12, ADR-009), ported verbatim from the prototype token
// sheet (docs/ui/prototype.html): one icon + colour + text label per status, and
// the checkpoint diamond marker. Three domains map onto the same seven visual
// keys: task status, loop signal and project state. No screen picks a status
// colour itself — everything goes through `StatusIcon` / `StatusPill`.

import type { LoopSignal } from "../../ipc/types/LoopSignal";
import type { TaskStatus } from "../../ipc/types/TaskStatus";

/** The seven visual keys the status map is built on (prototype `SV`/`LBL`). */
export type StatusKey =
  | "todo"
  | "in_progress"
  | "done"
  | "blocked"
  | "waiting"
  | "checkpoint"
  | "obsolete";

/** Project state shown as a rail dot (prototype `P[].st`). */
export type ProjectState =
  | "idle"
  | "progressing"
  | "running"
  | "waiting"
  | "blocked"
  | "done"
  | "checkpoint";

/**
 * The inner SVG (16×16 viewBox) for each status icon — identical to the
 * prototype's `SV`. `done`'s tick is drawn in `--bg` so it reads on the filled
 * disc in either theme.
 */
export const STATUS_SVG: Record<StatusKey, string> = {
  todo: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  in_progress:
    '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor"/>',
  done:
    '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="var(--bg)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  blocked:
    '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.8 12.2 12.2 3.8" stroke="currentColor" stroke-width="1.5"/>',
  waiting:
    '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 5v3.3l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  checkpoint:
    '<path d="M8 1.8 14.2 8 8 14.2 1.8 8z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 5.2 10.8 8 8 10.8 5.2 8z" fill="currentColor"/>',
  obsolete:
    '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.2 2.2"/>',
};

/** The text label for each status — identical to the prototype's `LBL`. */
export const STATUS_LABEL: Record<StatusKey, string> = {
  todo: "Todo",
  in_progress: "In progress",
  done: "Done",
  blocked: "Blocked",
  waiting: "Waiting for you",
  checkpoint: "Checkpoint",
  obsolete: "Obsolete",
};

/**
 * The token pair each status uses: `fg` is the (text-safe) foreground colour,
 * `bg` the pill/row tint. Both are CSS variables from tokens.css, so they flip
 * with `data-theme` and the raw-colour scan stays happy (no literals here).
 */
export const STATUS_COLOR: Record<StatusKey, { fg: string; bg: string }> = {
  todo: { fg: "var(--st-todo)", bg: "var(--st-todo-bg)" },
  in_progress: { fg: "var(--st-progress)", bg: "var(--st-progress-bg)" },
  done: { fg: "var(--st-done)", bg: "var(--st-done-bg)" },
  blocked: { fg: "var(--st-blocked)", bg: "var(--st-blocked-bg)" },
  waiting: { fg: "var(--st-waiting)", bg: "var(--st-waiting-bg)" },
  checkpoint: { fg: "var(--st-checkpoint)", bg: "var(--st-checkpoint-bg)" },
  obsolete: { fg: "var(--st-obsolete)", bg: "var(--st-obsolete-bg)" },
};

/**
 * A task status maps onto a visual key. A task of `type: checkpoint` keeps its
 * underlying status icon (todo/done) and gets the diamond marker separately; the
 * `checkpoint` status value itself (rare) shows the diamond. `other` falls back
 * to `todo` so an unknown status stays readable.
 */
export function statusKeyForTask(status: TaskStatus): StatusKey {
  switch (status) {
    case "todo":
    case "in_progress":
    case "done":
    case "blocked":
    case "obsolete":
    case "checkpoint":
      return status;
    default:
      return "todo";
  }
}

/** A loop signal maps onto a visual key — identical to the prototype's `SIG`. */
export function statusKeyForSignal(signal: LoopSignal): StatusKey {
  switch (signal) {
    case "CONTINUE":
      return "in_progress";
    case "CHECKPOINT":
      return "checkpoint";
    case "BLOCKED":
      return "blocked";
    case "NEEDS_HUMAN":
      return "waiting";
    case "DONE":
      return "done";
    default:
      // OTHER / a run error reads as blocked (prototype `SIG.ERROR`).
      return "blocked";
  }
}

/** A project state maps onto a visual key (rail dot → pill colour). */
export function statusKeyForProjectState(state: ProjectState): StatusKey {
  switch (state) {
    case "progressing":
    case "running":
      return "in_progress";
    case "waiting":
      return "waiting";
    case "blocked":
      return "blocked";
    case "done":
      return "done";
    case "idle":
    default:
      return "todo";
  }
}

/**
 * The project state shown on the home/rail from the data available now: a
 * project's loop signal from `tasks/progress.yaml` plus its task progress. The
 * live `running` and `waiting` states need the run state, which arrives with
 * tasks 025 and 028; until then a project that has made progress and whose last
 * signal was CONTINUE reads as `progressing` ("In progress"), while an untouched
 * one is `idle` ("Not started").
 */
export function projectStateForSignal(
  signal: LoopSignal | null,
  progress?: { done: number; total: number },
): ProjectState {
  switch (signal) {
    case "BLOCKED":
      return "blocked";
    case "DONE":
      return "done";
    case "CHECKPOINT":
      return "checkpoint";
    case "CONTINUE":
      // The loop is mid-build (a run's last iteration said keep going). With any
      // progress it reads as "In progress"; a fresh workspace stays idle.
      return progress && progress.done > 0 ? "progressing" : "idle";
    default:
      // null / NEEDS_HUMAN / OTHER — live running and waiting come later.
      return "idle";
  }
}

/** The token colour for each project dot (prototype `.dot.*` rules). */
export const PROJECT_DOT_COLOR: Record<ProjectState, string> = {
  idle: "var(--st-todo)",
  progressing: "var(--st-progress)",
  running: "var(--st-progress)",
  waiting: "var(--st-waiting)",
  blocked: "var(--st-blocked)",
  done: "var(--st-done)",
  checkpoint: "var(--st-checkpoint)",
};
