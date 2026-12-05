// The run-control state hook (R7): subscribes to a project's `run-*` events
// (task 026 → lib.rs) and keeps the live run phase the header and the
// Implementation banner render from. The decision logic (labels, disabled
// reasons, banner) lives in the pure `control.ts`; this hook only tracks state
// and wires the IPC. The activity feed and status panel are tasks 029/031 — this
// hook deliberately carries only what run *control* needs.

import { useEffect, useRef, useState } from "react";

import type { LoopSignal } from "../ipc/types/LoopSignal";
import { externalLoopHolder, onRun, startRun, stopRun, type RunWaiting } from "../ipc/client";
import type { RunEnded } from "./control";

export type RunPhase = "idle" | "running" | "waiting";

/** The live run state the UI renders. */
export interface RunState {
  phase: RunPhase;
  /** The current 1-based iteration while running, else null. */
  iteration: number | null;
  /** The active wait (retry / usage limit), while `phase === "waiting"`. */
  waiting: RunWaiting | null;
  /** The finished run's banner data, shown after a run ends (cleared on next start). */
  ended: RunEnded | null;
  /** A live external loop (CLI) holding the lock, blocking Start. */
  externalLockHolder: number | null;
}

/** Parse a `run-ended` reason + the last iteration signal into a `RunEnded`. */
function endedFrom(reason: string, lastSignal: LoopSignal | null): RunEnded {
  // The runner reports an error reason containing "error"/"exited" with the log
  // path; otherwise the stopping signal (if any) drives the banner colour.
  const error = /exited with an error|no loop signal/i.test(reason);
  return { signal: error ? null : lastSignal, reason, error };
}

/**
 * Track a project's run and expose the controls. Resubscribes when `project`
 * changes. On mount and after each run ends it refreshes the external-lock
 * holder (a CLI loop may have taken or released `files/loop.pid`).
 */
export function useRun(project: string): {
  state: RunState;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  dismissEnded: () => void;
  isActive: boolean;
} {
  const [state, setState] = useState<RunState>({
    phase: "idle",
    iteration: null,
    waiting: null,
    ended: null,
    externalLockHolder: null,
  });
  // The last non-CONTINUE signal an iteration produced this run, used to colour
  // the end banner (the `run-ended` event carries only the reason).
  const lastSignal = useRef<LoopSignal | null>(null);

  function refreshLock() {
    externalLoopHolder(project)
      .then((holder) => setState((s) => ({ ...s, externalLockHolder: holder })))
      .catch(() => {});
  }

  useEffect(() => {
    lastSignal.current = null;
    refreshLock();

    const unlisten = onRun(project, {
      onStarted: () => {
        lastSignal.current = null;
        setState((s) => ({ ...s, phase: "running", iteration: null, waiting: null, ended: null }));
      },
      onIteration: (it) => {
        if (it.ended) {
          if (it.signal && it.signal !== "CONTINUE") lastSignal.current = it.signal as LoopSignal;
          // Stay in the running phase; `run-ended` moves us out.
          setState((s) => ({ ...s, phase: "running", waiting: null }));
        } else {
          setState((s) => ({ ...s, phase: "running", iteration: it.iteration, waiting: null }));
        }
      },
      onWaiting: (w) => setState((s) => ({ ...s, phase: "waiting", waiting: w })),
      onEnded: (reason) => {
        setState((s) => ({
          ...s,
          phase: "idle",
          iteration: null,
          waiting: null,
          ended: endedFrom(reason, lastSignal.current),
        }));
        // The lock is released on exit; re-check so Start re-enables.
        refreshLock();
      },
    });

    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  async function start() {
    // Clear any previous end banner and optimistically enter running; a failed
    // start (bad claude path, or a lock we lost the race for) surfaces as an
    // error turn / a `run-ended`, which resets the phase.
    setState((s) => ({ ...s, ended: null }));
    await startRun(project);
  }

  async function stop() {
    await stopRun(project);
  }

  function dismissEnded() {
    setState((s) => ({ ...s, ended: null }));
  }

  return {
    state,
    start,
    stop,
    dismissEnded,
    isActive: state.phase === "running" || state.phase === "waiting",
  };
}
