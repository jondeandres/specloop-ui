import { useEffect, useState } from "react";
import { Play, Square } from "lucide-react";

import { StatusPill } from "../components/status/StatusPill";
import { endState, isStopSignal, runControl, waitingPillText } from "./control";
import { statusKeyForSignal } from "../components/status/statusMap";
import type { RunState } from "./useRun";
import type { LoopSignal } from "../ipc/types/LoopSignal";

/** Local `HH:MM` for an epoch instant (usage-limit reset text). */
function hhmm(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The project header's run control (R7, prototype S7a header): a loop pill plus
 * Start / Resume / Stop. While idle it shows Start (or Resume once work has
 * begun), disabled with the reason beside it for the four blocked cases; while
 * running or waiting it shows the live pill and Stop. Shown in every section's
 * header (the prototype keeps it on the project header, not only Implementation).
 */
export default function RunControlHeader({
  state,
  onStart,
  onStop,
  summary,
}: {
  state: RunState;
  onStart: () => void;
  onStop: () => void;
  summary: {
    done: number;
    total: number;
    unsyncedChanges: number;
    lastSignal: LoopSignal | null;
    openQuestions: number;
  };
}) {
  // Re-render each minute so the usage-limit reset time stays current.
  const [, tick] = useState(0);
  useEffect(() => {
    if (state.phase !== "waiting") return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [state.phase]);

  if (state.phase === "running") {
    const label = state.iteration ? `Running · iteration ${state.iteration}` : "Running";
    return (
      <div className="flex items-center gap-2.5">
        <StatusPill status="in_progress" label={label} />
        <button type="button" data-testid="loop-stop" className="btn" onClick={onStop}>
          <Square size={14} aria-hidden="true" />
          Stop
        </button>
      </div>
    );
  }

  if (state.phase === "waiting") {
    const w = state.waiting;
    // A pending agent question reads "Waiting for you" (prototype S7c); a
    // retry/usage-limit wait reads its own pill text (ADR-010).
    const label = state.runQuestion
      ? "Waiting for you"
      : w
        ? waitingPillText(w.reason === "usage_limit" ? "usage_limit" : "retry", w.until, hhmm)
        : "Waiting";
    return (
      <div className="flex items-center gap-2.5">
        <StatusPill status="waiting" label={label} />
        <button type="button" data-testid="loop-stop" className="btn" onClick={onStop}>
          <Square size={14} aria-hidden="true" />
          Stop
        </button>
      </div>
    );
  }

  // Idle: Start / Resume, with the disabled reason beside it when blocked.
  const control = runControl({
    done: summary.done,
    total: summary.total,
    unsyncedChanges: summary.unsyncedChanges,
    lastSignal: summary.lastSignal,
    externalLockHolder: state.externalLockHolder,
    openQuestions: summary.openQuestions,
  });
  const testid = control.kind === "resume" ? "loop-resume" : "loop-start";
  // A loop left stopped by a signal (this session or persisted) reads
  // "Stopped · <SIGNAL>" (prototype S7d/S7e header).
  const stopped = endState(state.ended, summary.lastSignal, null)?.signal ?? null;
  return (
    <div className="flex items-center gap-2.5">
      {isStopSignal(stopped) ? (
        <StatusPill status={statusKeyForSignal(stopped)} label={`Stopped · ${stopped}`} />
      ) : null}
      {!control.enabled && control.reason ? (
        <span data-testid="loop-start-reason" className="text-xs text-text-3">
          {control.reason}
        </span>
      ) : null}
      <button
        type="button"
        data-testid={testid}
        className="btn btn-pri"
        disabled={!control.enabled}
        title={control.reason ?? undefined}
        onClick={onStart}
      >
        <Play size={14} aria-hidden="true" />
        {control.label}
      </button>
    </div>
  );
}
