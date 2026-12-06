// The run control's pure logic (R7, prototype S7a header): given the current run
// phase, the workspace task state and whether an external loop holds the lock,
// decide the Start/Resume button — its label, whether it is enabled, and the
// disabled reason to show beside it. Kept pure (no React, no IPC) so the four
// disabled cases are unit-tested directly and the header just renders the result.

import type { LoopSignal } from "../ipc/types/LoopSignal";
import type { StatusKey } from "../components/status/statusMap";
import { statusKeyForSignal } from "../components/status/statusMap";

/**
 * The run's live phase, driven by the backend's run events (task 026):
 * - `idle`: no run active (never started, or stopped/ended) — Start/Resume shows.
 * - `running`: an iteration is in flight — Stop shows.
 * - `waiting`: the loop is pausing before (re)running (retry / usage limit,
 *   ADR-010) — Stop shows (and works while waiting).
 */
export type RunPhase = "idle" | "running" | "waiting";

/** What the header's primary control should render (prototype `header.loop`). */
export interface RunControl {
  /** `start` (never run) vs `resume` (tasks done/in progress) — prototype labels. */
  kind: "start" | "resume";
  label: string;
  /** False disables the button; `reason` then explains why (loop-start-reason). */
  enabled: boolean;
  /** The disabled reason shown beside the button, or null when enabled. */
  reason: string | null;
}

/** The inputs the control decision needs from the open workspace + run state. */
export interface RunControlInput {
  /** Tasks done / total (excluding obsolete) from the status summary. */
  done: number;
  total: number;
  /** Unsynced `spec-changes.yaml` entries — a non-zero count blocks Start. */
  unsyncedChanges: number;
  /** The last recorded loop signal, used to pick Start vs Resume wording. */
  lastSignal: LoopSignal | null;
  /** The PID of a live *external* loop holding `files/loop.pid` (a CLI loop). */
  externalLockHolder: number | null;
  /**
   * Unresolved open questions in `tasks/progress.yaml` (R9). While any remain,
   * Resume is blocked — resuming would hit the same blocker; the user resolves
   * them (prototype S7d "Resolve") first. Defaults to 0 (nothing to resolve).
   */
  openQuestions?: number;
}

/**
 * Decide the Start/Resume control for an idle run (prototype S7a). The four
 * disabled cases, in the order the reason is shown: no tasks, out of sync, an
 * external loop already running, all tasks done. (A run active is handled by the
 * caller showing Stop instead, so it is not a case here.)
 */
export function runControl(input: RunControlInput): RunControl {
  const { done, total, unsyncedChanges, lastSignal, externalLockHolder } = input;
  const openQuestions = input.openQuestions ?? 0;

  // Resume once any task is done or a run left work in progress; else Start.
  const started = done > 0 || lastSignal !== null;
  const kind: RunControl["kind"] = started ? "resume" : "start";
  const label = started ? "Resume" : "Start";

  if (total === 0) {
    return { kind, label, enabled: false, reason: "No tasks yet. Sync tasks from the spec first." };
  }
  if (unsyncedChanges > 0) {
    return {
      kind,
      label,
      enabled: false,
      reason: "Tasks are out of sync with the spec. Sync tasks first.",
    };
  }
  if (externalLockHolder !== null) {
    return {
      kind,
      label,
      enabled: false,
      reason: `A loop is already running (PID ${externalLockHolder}).`,
    };
  }
  if (openQuestions > 0) {
    return {
      kind,
      label,
      enabled: false,
      reason: `Resolve the ${openQuestions} open question${openQuestions === 1 ? "" : "s"} first.`,
    };
  }
  if (done >= total) {
    return { kind, label, enabled: false, reason: "All tasks are done." };
  }
  return { kind, label, enabled: true, reason: null };
}

/** Why the loop is waiting (from a `run-waiting` event), for the header pill. */
export type WaitReason = "retry" | "usage_limit";

/**
 * The header pill text while the loop waits (ADR-010, prototype S7c): a transient
 * retry, or a usage-limit reset until a wall-clock time. `until` is epoch ms;
 * `formatTime` renders the local `HH:MM` (injected so the unit test is stable).
 */
export function waitingPillText(
  reason: WaitReason,
  until: number,
  formatTime: (epochMs: number) => string,
): string {
  return reason === "usage_limit"
    ? `Waiting for usage limit until ${formatTime(until)}`
    : "Retrying…";
}

/** A finished run (from `run-ended`), for the end-of-run banner (prototype S7d/e). */
export interface RunEnded {
  /** The stopping loop signal, or null for a plain stop / an error. */
  signal: LoopSignal | null;
  /** The human-readable reason (signal reason, a limit, an error, or "stopped"). */
  reason: string;
  /** True when the run ended on an error rather than a signal. */
  error: boolean;
}

/** How the end-of-run banner reads (prototype S7d/e `loop-stopped`). */
export interface RunBanner {
  /** The status colour key (banner tint): per signal, error → blocked (red). */
  key: StatusKey;
  /** The lead sentence (e.g. "Loop stopped: BLOCKED."). */
  title: string;
  /** The detail line (the reason verbatim). */
  detail: string;
}

/**
 * Build the end-of-run banner from a finished run (prototype S7d/e). Each signal
 * has its own colour (via `statusKeyForSignal`): CHECKPOINT violet, BLOCKED red,
 * NEEDS_HUMAN amber, DONE green, error red. DONE reads "finished", the rest
 * "stopped"; an error leads with "Loop error".
 */
export function runBanner(ended: RunEnded): RunBanner {
  if (ended.error) {
    return { key: "blocked", title: "Loop error.", detail: ended.reason };
  }
  if (ended.signal === null) {
    // A plain stop (the user pressed Stop / wrote files/STOP).
    return { key: "todo", title: "Loop stopped.", detail: ended.reason };
  }
  const key = statusKeyForSignal(ended.signal);
  const verb = ended.signal === "DONE" ? "finished" : "stopped";
  return { key, title: `Loop ${verb}: ${ended.signal}.`, detail: ended.reason };
}

/** The signals that leave the loop stopped (or finished): the header reads "Stopped · <SIGNAL>". */
const STOP_SIGNALS: readonly LoopSignal[] = ["BLOCKED", "NEEDS_HUMAN", "CHECKPOINT", "DONE"];

/** True for a loop signal that stopped (or finished) the loop. */
export function isStopSignal(signal: LoopSignal | null | undefined): signal is LoopSignal {
  return signal != null && STOP_SIGNALS.includes(signal);
}

/**
 * The end state to show while idle (prototype S7d/S7e): this session's finished
 * run if there is one, else the persisted last signal from `progress.yaml` when
 * it stopped the loop — so re-opening a BLOCKED or DONE project shows its end
 * state without a run in this session. Null when nothing has stopped the loop.
 */
export function endState(
  ended: RunEnded | null,
  lastSignal: LoopSignal | null,
  lastReason: string | null,
): RunEnded | null {
  if (ended) return ended;
  if (isStopSignal(lastSignal)) return { signal: lastSignal, reason: lastReason ?? "", error: false };
  return null;
}
