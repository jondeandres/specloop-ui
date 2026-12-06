// The build loop (R7, ADR-002/010/011). One fresh session per iteration running
// `/specloop:run-next`; read `files/.loop-signal`; CONTINUE → next iteration,
// any other signal → stop with it. Ported from the plugin's `bin/specloop-loop`
// so an app run and a CLI run behave identically and share the `files/loop.pid`
// lock: honours `files/STOP`, enforces the iteration and time limits, retries
// transient errors (60 s, then 300 s, max 2), waits for a usage-limit reset, and
// holds `caffeinate` for the run's lifetime. Every effect the test needs to
// control — the clock, waiting, the lock's liveness check, `caffeinate`, and the
// iteration itself — is injected, so the suite drives the whole loop
// deterministically over a temp workspace with a recorded SDK stream (ADR-011).

import type { Message } from "../protocol/codec.js";
import type { RunStartPayload } from "../protocol/RunStartPayload.js";
import type { QueryFn } from "../sessions/plan.js";
import { createCondenser } from "../condenser/condenser.js";
import { runIteration, type FeedSink, type IterationResult } from "./iteration.js";
import { isTransientError, isUsageLimit, usageLimitResetUntil } from "./patterns.js";
import { createRunQuestionController, type RunQuestionController } from "./questions.js";
import type { CanUseToolFn } from "../policy/questions.js";
import type { LoopWorkspace } from "./workspace.js";

/** Exit codes, mirroring the plugin loop so app and CLI runs agree. */
export const EXIT = {
  OK: 0, // done or stopped
  LOCKED: 3, // a loop is already running
  BLOCKED: 10, // blocked / needs human
  CHECKPOINT: 11, // checkpoint
  MISSING_SIGNAL: 12, // no signal written
  CLAUDE_ERROR: 13, // session error
  LIMIT: 14, // iteration/time limit, or a limit reset past the deadline
} as const;

/** Runner defaults, matching the plugin loop's env defaults (ADR-002/010). */
const DEFAULT_MAX_ITERATIONS = 50;
const DEFAULT_MAX_HOURS = 8;
const MAX_RETRIES = 2;
const UNPARSABLE_LIMIT_WAIT_MS = 30 * 60_000; // 30 min when the reset time can't be read
const RETRY_DELAYS_MS = [60_000, 300_000]; // 1 min, then 5 min
const WAIT_POLL_MS = 30_000; // re-check STOP every 30 s while waiting

/** A `caffeinate` handle the runner holds for the run's lifetime (macOS). */
export interface CaffeinateHandle {
  stop(): void;
}

/** Effects the runner depends on; all injected so tests stay deterministic. */
export interface LoopDeps {
  /** The project filesystem (lock, signal, STOP, exit, logs). */
  workspace: LoopWorkspace;
  /** The SDK `query()` for each iteration (or a recorded-stream fake). */
  query: QueryFn;
  /** Send a protocol [`Message`] to the host (run/iteration events). */
  emit: (message: Message) => void;
  /** Wall clock in epoch ms (injected so limits/waits are deterministic). */
  now: () => number;
  /** A log-filename timestamp (YYYYMMDD-HHMMSS) for an instant. */
  stamp: (epochMs: number) => string;
  /**
   * Wait `ms`, resolving early if `signal` aborts. Injected so tests resolve it
   * at once and assert the requested delays instead of really sleeping.
   */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The loop process's PID, written into the lock (real: `process.pid`). */
  pid: number;
  /** Whether a PID is a live process (real: `process.kill(pid, 0)`). */
  isAlive: (pid: number) => boolean;
  /** Start `caffeinate -i -w <pid>`; `null` off macOS or when unavailable. */
  startCaffeinate: (pid: number) => CaffeinateHandle | null;
  /** The sidecar's live `claude` child PIDs (ADR-014; real: a `ps` scan). Optional. */
  listClaudeChildren?: (claudePath: string) => Promise<number[]>;
}

/** The outcome of a whole run: an exit code and the reason reported to the host. */
export interface RunResult {
  code: number;
  reason: string;
}

/**
 * Run the build loop to completion and return its exit code + reason. Emits
 * `run_started`, `iteration_started`, `iteration_ended`, `run_waiting` and
 * `run_ended` as it goes, and always releases the lock and writes `files/loop.exit`.
 *
 * `stop` aborts the run cooperatively (the host's Stop button / a `run_stop`):
 * like `files/STOP`, it ends the run after the current iteration and cuts any
 * wait short. A `files/STOP` file is honoured the same way.
 */
export async function runLoop(
  payload: RunStartPayload,
  deps: LoopDeps,
  stop: AbortSignal = new AbortController().signal,
  /**
   * Called once with the run's question controller (R9). The host routes an
   * `answer_run` / `cancel` to it so a mid-run `AskUserQuestion` can be answered.
   */
  onQuestions?: (controller: RunQuestionController) => void,
): Promise<RunResult> {
  const { workspace, emit, now } = deps;

  // Take the lock first. A live holder (a CLI loop or another run) blocks us.
  if (!workspace.acquireLock(deps.pid, deps.isAlive)) {
    const holder = workspace.lockHolder();
    const reason = `a loop is already running${holder !== null ? ` (PID ${holder})` : ""}`;
    const message = `${reason}. Stop it with: touch files/STOP`;
    emit({ type: "error", payload: { message } });
    emit({ type: "run_ended", payload: { reason } });
    // No lock taken → do not release it (that would clobber the holder's).
    return { code: EXIT.LOCKED, reason };
  }

  const caffeinate = deps.startCaffeinate(deps.pid);
  // A fresh run starts clean: clear any stale STOP left by a previous run.
  workspace.clearStop();
  emit({ type: "run_started" });

  const maxIterations = payload.max_iterations ?? DEFAULT_MAX_ITERATIONS;
  const maxHours = payload.max_hours ?? DEFAULT_MAX_HOURS;
  const permissionMode = payload.permission_mode ?? "auto";
  const deadline = now() + maxHours * 3_600_000;

  // One condenser for the whole run so it tracks the current task across
  // iterations (R8, ADR-004); each entry it produces is emitted as a `feed`
  // message, which the host persists and forwards to the Implementation view.
  const feed: FeedSink = {
    condenser: createCondenser(),
    emit: (entry) =>
      emit({
        type: "feed",
        payload: {
          iteration: entry.iteration,
          task: entry.task,
          kind: entry.kind,
          text: entry.text,
          // ts-rs maps the Rust `Option<String>` to `string | null`.
          detail: entry.detail ?? null,
        },
      }),
  };

  // One question controller for the whole run (R9): an iteration's
  // `AskUserQuestion` is held and emitted as `run_question`; the host answers via
  // `answer_run`, routed to this controller. `currentIteration` is read when a
  // question is asked so its feed entry groups under the right iteration.
  let currentIteration = 0;
  const questions = createRunQuestionController(emit, feed, () => currentIteration);
  onQuestions?.(questions);

  const result = await runIterations(payload, deps, stop, {
    maxIterations,
    maxHours,
    permissionMode,
    deadline,
  }, feed, questions.canUseTool, (n) => {
    currentIteration = n;
  });

  // A pending question can't survive the run ending; release it so the SDK tears
  // the final iteration down cleanly if it were still waiting.
  questions.abort();
  caffeinate?.stop();
  workspace.releaseLock(result.code);
  emit({ type: "run_ended", payload: { reason: result.reason } });
  return result;
}

interface Limits {
  maxIterations: number;
  maxHours: number;
  permissionMode: string;
  deadline: number;
}

/** The iteration loop itself, after the lock is held (so the caller always releases it). */
async function runIterations(
  payload: RunStartPayload,
  deps: LoopDeps,
  stop: AbortSignal,
  limits: Limits,
  feed: FeedSink,
  canUseTool: CanUseToolFn,
  setIteration: (n: number) => void,
): Promise<RunResult> {
  const { workspace, emit, now } = deps;

  for (let iteration = 1; iteration <= limits.maxIterations; iteration++) {
    setIteration(iteration);
    // STOP and the time limit are checked between iterations.
    if (stopped(workspace, stop)) {
      workspace.clearStop();
      return { code: EXIT.OK, reason: "stopped" };
    }
    if (now() >= limits.deadline) {
      return { code: EXIT.LIMIT, reason: `time limit (${limits.maxHours}h) reached` };
    }

    const iterResult = await runIterationWithRetries(payload, deps, stop, limits, iteration, feed, canUseTool);
    if (iterResult.stopped) {
      workspace.clearStop();
      return { code: EXIT.OK, reason: "stopped" };
    }
    if (iterResult.terminal) return iterResult.terminal;

    const outcome = iterResult.outcome!;
    emit({
      type: "iteration_ended",
      payload: {
        iteration,
        signal: outcome.signal,
        reason: outcome.reason,
        log_path: outcome.logPath,
      },
    });

    switch (outcome.signal) {
      case "CONTINUE":
        continue;
      case "DONE":
        return { code: EXIT.OK, reason: outcome.reason || "done" };
      case "CHECKPOINT":
        return { code: EXIT.CHECKPOINT, reason: outcome.reason || "checkpoint" };
      case "BLOCKED":
      case "NEEDS_HUMAN":
        return { code: EXIT.BLOCKED, reason: outcome.reason || outcome.signal };
      default: {
        const reason = `no loop signal written — stopping to be safe. See ${outcome.logPath}`;
        emit({ type: "error", payload: { message: reason } });
        return { code: EXIT.MISSING_SIGNAL, reason };
      }
    }
  }

  return { code: EXIT.LIMIT, reason: `iteration limit (${limits.maxIterations}) reached` };
}

/** One iteration's result after retries/limit waits: it stopped, hit a terminal state, or produced a signal. */
interface IterationOutcome {
  stopped?: boolean;
  terminal?: RunResult;
  outcome?: { signal: string; reason: string; logPath: string };
}

/**
 * Run a single iteration, retrying transient errors and waiting out usage limits
 * (ADR-010). On success, reads and returns the loop signal. STOP during any wait
 * ends the run. A non-transient session error is terminal (`CLAUDE_ERROR`).
 */
async function runIterationWithRetries(
  payload: RunStartPayload,
  deps: LoopDeps,
  stop: AbortSignal,
  limits: Limits,
  iteration: number,
  feed: FeedSink,
  canUseTool: CanUseToolFn,
): Promise<IterationOutcome> {
  const { workspace, emit, now } = deps;

  for (let attempt = 0; ; attempt++) {
    workspace.removeSignal();
    const stamp = deps.stamp(now());
    emit({ type: "iteration_started", payload: { iteration } });

    const abort = new AbortController();
    const result = await runIteration(
      deps.query,
      {
        cwd: payload.cwd,
        claudePath: payload.claude_path,
        permissionMode: limits.permissionMode,
        model: payload.model ?? undefined,
        maxBudgetUsd: payload.max_budget_usd ?? undefined,
        abortController: abort,
        canUseTool,
        onProcess: (pid, logPath) => emit({ type: "claude_process", payload: { pid, log_path: logPath } }),
        listClaude: deps.listClaudeChildren
          ? () => deps.listClaudeChildren!(payload.claude_path)
          : undefined,
      },
      workspace,
      stamp,
      iteration,
      feed,
    );

    if (result.ok) {
      const signal = workspace.readSignal();
      return {
        outcome: {
          signal: signal?.signal ?? "",
          reason: signal?.reason ?? "",
          logPath: result.logPath,
        },
      };
    }

    // The session errored. A usage limit waits for the reset (not a retry); a
    // transient error retries up to the cap; anything else stops the run.
    if (isUsageLimit(result.output)) {
      const waited = await waitForUsageLimit(result, deps, stop, limits);
      if (waited.stopped) return { stopped: true };
      if (waited.terminal) return { terminal: waited.terminal };
      // A limit wait is not a retry: don't advance `attempt`.
      attempt--;
      continue;
    }

    if (attempt < MAX_RETRIES && isTransientError(result.output)) {
      const delay = RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
      emit({ type: "run_waiting", payload: { reason: "retry", until: now() + delay } });
      await deps.sleep(delay, stop);
      if (stopped(workspace, stop)) return { stopped: true };
      if (now() >= limits.deadline) {
        return { terminal: { code: EXIT.LIMIT, reason: `time limit (${limits.maxHours}h) reached` } };
      }
      continue;
    }

    const reason = `claude exited with an error — see ${result.logPath}`;
    emit({ type: "error", payload: { message: `${reason}${result.error ? `: ${result.error}` : ""}` } });
    return { terminal: { code: EXIT.CLAUDE_ERROR, reason } };
  }
}

/** Wait out a usage-limit reset, honouring STOP and the deadline (ADR-010). */
async function waitForUsageLimit(
  result: IterationResult,
  deps: LoopDeps,
  stop: AbortSignal,
  limits: Limits,
): Promise<{ stopped?: boolean; terminal?: RunResult }> {
  const { emit, now } = deps;
  const parsed = usageLimitResetUntil(result.output, now());
  const until = parsed ?? now() + UNPARSABLE_LIMIT_WAIT_MS;

  if (until >= limits.deadline) {
    return {
      terminal: {
        code: EXIT.LIMIT,
        reason: `usage limit resets after the time limit (${limits.maxHours}h) — stopping. See ${result.logPath}`,
      },
    };
  }

  emit({ type: "run_waiting", payload: { reason: "usage_limit", until } });
  // Poll so a STOP during the wait is honoured promptly (as the script does).
  while (now() < until) {
    const slice = Math.min(WAIT_POLL_MS, until - now());
    await deps.sleep(slice, stop);
    if (stopped(deps.workspace, stop)) return { stopped: true };
  }
  return {};
}

/** Whether the run should stop: the host aborted, or `files/STOP` exists. */
function stopped(workspace: LoopWorkspace, stop: AbortSignal): boolean {
  return stop.aborted || workspace.stopRequested();
}
