import { describe, expect, test } from "vitest";

import type { Message } from "../protocol/codec.js";
import type { RunStartPayload } from "../protocol/RunStartPayload.js";
import type { QueryFn, SdkMessage } from "../sessions/plan.js";
import { EXIT, runLoop, type CaffeinateHandle, type LoopDeps } from "./runner.js";
import type { LoopSignal, LoopWorkspace } from "./workspace.js";

// ───────────────────────── test doubles ─────────────────────────

/** One scripted iteration: what the session outputs, and the signal it writes. */
interface ScriptStep {
  /** Text the session "prints" (for transient/usage-limit matching). */
  output?: string;
  /** Throw this instead of finishing (an SDK error). */
  throws?: string;
  /** The loop signal this iteration writes (CONTINUE/DONE/…); undefined = none. */
  signal?: LoopSignal;
  /** Raw SDK messages the session yields before its result (for feed condensing). */
  messages?: SdkMessage[];
}

/**
 * A fully in-memory workspace + scripted iteration source. `query` consumes one
 * script step per call: it yields a `result` message carrying `output`, writes
 * the step's `signal`, or throws. The lock, STOP, signal and exit are plain state
 * the test can read and poke. `stopAfter` fires a callback once a given number of
 * iterations have started (to simulate STOP arriving mid-run).
 */
function harness(
  steps: ScriptStep[],
  opts: { liveHolder?: number; onStart?: (iteration: number) => void } = {},
) {
  const state = {
    lockPid: opts.liveHolder ?? (null as number | null),
    exitCode: null as number | null,
    signal: null as LoopSignal | null,
    stop: false,
    logs: {} as Record<string, string[]>,
    starts: 0,
  };

  const workspace: LoopWorkspace = {
    acquireLock(pid, isAlive) {
      if (state.lockPid !== null && state.lockPid !== pid && isAlive(state.lockPid)) return false;
      state.lockPid = pid;
      state.exitCode = null;
      return true;
    },
    lockHolder: () => state.lockPid,
    releaseLock(code) {
      state.exitCode = code;
      state.lockPid = null;
    },
    removeSignal() {
      state.signal = null;
    },
    readSignal: () => state.signal,
    stopRequested: () => state.stop,
    clearStop() {
      state.stop = false;
    },
    logPath: (stamp, iteration) => `files/logs/${stamp}-iter${iteration}.jsonl`,
    appendLog(path, line) {
      (state.logs[path] ??= []).push(line);
    },
  };

  let next = 0;
  const query: QueryFn = async function* () {
    const step = steps[Math.min(next, steps.length - 1)];
    next++;
    state.starts++;
    opts.onStart?.(state.starts);
    if (step.messages) for (const m of step.messages) yield m;
    if (step.throws) {
      // Emit a result with the output first (so the log has it), then throw.
      if (step.output) yield resultMessage(step.output);
      throw new Error(step.throws);
    }
    if (step.output) yield resultMessage(step.output);
    if (step.signal) state.signal = step.signal;
  };

  return { state, workspace, query };
}

function resultMessage(text: string): SdkMessage {
  return { type: "result", session_id: "s", ...({ result: text } as object) } as SdkMessage;
}

/** A fake clock the test advances; also feeds `sleep`. */
function fakeClock(startMs = 0) {
  let t = startMs;
  const waits: number[] = [];
  return {
    waits,
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    /** Resolve `sleep` immediately but advance the clock by the requested delay. */
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
    },
  };
}

function makeDeps(
  h: ReturnType<typeof harness>,
  clock: ReturnType<typeof fakeClock>,
  over: Partial<LoopDeps> = {},
): { deps: LoopDeps; emitted: Message[]; caffeinate: { started: boolean; stopped: boolean } } {
  const emitted: Message[] = [];
  const caffeinate = { started: false, stopped: false };
  const deps: LoopDeps = {
    workspace: h.workspace,
    query: h.query,
    emit: (m) => emitted.push(m),
    now: clock.now,
    stamp: (ms) => `t${ms}`,
    sleep: (ms) => clock.sleep(ms),
    pid: 4242,
    isAlive: () => true,
    startCaffeinate: (): CaffeinateHandle | null => {
      caffeinate.started = true;
      return { stop: () => (caffeinate.stopped = true) };
    },
    ...over,
  };
  return { deps, emitted, caffeinate };
}

function payload(over: Partial<RunStartPayload> = {}): RunStartPayload {
  return { cwd: "/ws", claude_path: "/c", ...over };
}

const types = (ms: Message[]) => ms.map((m) => m.type);
const find = <T extends Message["type"]>(ms: Message[], type: T) =>
  ms.filter((m) => m.type === type) as Extract<Message, { type: T }>[];

// ───────────────────────── tests ─────────────────────────

describe("loop runner — signals", () => {
  test("CONTINUE runs the next iteration; DONE stops with its reason", async () => {
    const h = harness([
      { signal: { signal: "CONTINUE", reason: "task 009 done" } },
      { signal: { signal: "DONE", reason: "all tasks done" } },
    ]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("all tasks done");
    expect(h.state.starts).toBe(2);
    const ended = find(emitted, "iteration_ended");
    expect(ended.map((e) => e.payload.signal)).toEqual(["CONTINUE", "DONE"]);
    // run_started once, run_ended once, lock released with the exit code.
    expect(types(emitted).filter((t) => t === "run_started")).toHaveLength(1);
    expect(find(emitted, "run_ended")[0].payload.reason).toBe("all tasks done");
    expect(h.state.exitCode).toBe(EXIT.OK);
    expect(h.state.lockPid).toBeNull();
  });

  test("emits condensed feed messages from the iteration's SDK stream (R8)", async () => {
    // One iteration whose stream names a task, edits a file, then finishes. The
    // runner's condenser (one per run) turns the main actions into `feed`
    // messages, grouped under the announced task; raw output is not surfaced.
    const asText = (text: string): SdkMessage =>
      ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) as SdkMessage;
    const asEdit = (path: string): SdkMessage =>
      ({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "tool_use", id: "e", name: "Edit", input: { file_path: path } }] },
      }) as SdkMessage;

    const h = harness([
      {
        messages: [asText("Picking the next task: 010."), asEdit("src/foo.ts")],
        signal: { signal: "DONE", reason: "done" },
      },
    ]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    await runLoop(payload(), deps);

    const feeds = find(emitted, "feed");
    expect(feeds.map((f) => f.payload.text)).toEqual([
      "Picking the next task: 010.",
      "Edited `src/foo.ts`",
    ]);
    // Both entries group under the announced task and carry the iteration.
    expect(feeds.every((f) => f.payload.task === "010" && f.payload.iteration === 1)).toBe(true);
  });

  test.each([
    ["CHECKPOINT", EXIT.CHECKPOINT],
    ["BLOCKED", EXIT.BLOCKED],
    ["NEEDS_HUMAN", EXIT.BLOCKED],
  ])("%s stops the run with that signal", async (signal, code) => {
    const h = harness([{ signal: { signal, reason: `${signal} reason` } }]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(code);
    expect(result.reason).toBe(`${signal} reason`);
    expect(find(emitted, "iteration_ended")[0].payload.signal).toBe(signal);
    expect(h.state.starts).toBe(1);
  });

  test("a missing signal stops the run with an error (MISSING_SIGNAL)", async () => {
    const h = harness([{ output: "ran but wrote nothing" /* no signal */ }]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.MISSING_SIGNAL);
    expect(find(emitted, "error")).toHaveLength(1);
    expect(find(emitted, "run_ended")[0].payload.reason).toContain("no loop signal");
    expect(h.state.exitCode).toBe(EXIT.MISSING_SIGNAL);
  });

  test("a session error stops the run (CLAUDE_ERROR) and reports the log path", async () => {
    const h = harness([{ throws: "claude exited with code 1", output: "boom" }]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.CLAUDE_ERROR);
    const err = find(emitted, "error")[0];
    expect(err.payload.message).toContain("files/logs/");
    expect(err.payload.message).toContain("claude exited with code 1");
  });
});

describe("loop runner — STOP and limits", () => {
  test("files/STOP ends the run after the current iteration", async () => {
    // Iteration 1 CONTINUEs; STOP appears during iteration 2, so after it the
    // run stops before a third iteration.
    const h = harness(
      [
        { signal: { signal: "CONTINUE", reason: "1" } },
        { signal: { signal: "CONTINUE", reason: "2" } },
        { signal: { signal: "CONTINUE", reason: "3" } },
      ],
      { onStart: (n) => (n === 2 ? (h.state.stop = true) : undefined) },
    );
    const clock = fakeClock();
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("stopped");
    expect(h.state.starts).toBe(2); // the in-progress iteration finished; no third
    expect(h.state.stop).toBe(false); // STOP was consumed
  });

  test("the host stop signal ends the run after the current iteration", async () => {
    const stop = new AbortController();
    const h = harness(
      [
        { signal: { signal: "CONTINUE", reason: "1" } },
        { signal: { signal: "CONTINUE", reason: "2" } },
      ],
      { onStart: (n) => (n === 1 ? stop.abort() : undefined) },
    );
    const clock = fakeClock();
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps, stop.signal);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("stopped");
    expect(h.state.starts).toBe(1);
  });

  test("the iteration limit is enforced", async () => {
    const h = harness([{ signal: { signal: "CONTINUE", reason: "again" } }]); // always CONTINUE
    const clock = fakeClock();
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload({ max_iterations: 3 }), deps);

    expect(result.code).toBe(EXIT.LIMIT);
    expect(result.reason).toContain("iteration limit (3)");
    expect(h.state.starts).toBe(3);
  });

  test("the time limit is enforced between iterations", async () => {
    // Each iteration start advances the clock 5h. The deadline is checked
    // *between* iterations: after two iterations (now 10h) the pre-check for a
    // third trips the 8h limit, so exactly two run.
    const clock = fakeClock();
    const h = harness([{ signal: { signal: "CONTINUE", reason: "again" } }], {
      onStart: () => clock.advance(5 * 3_600_000),
    });
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload({ max_hours: 8 }), deps);

    expect(result.code).toBe(EXIT.LIMIT);
    expect(result.reason).toContain("time limit (8h)");
    expect(h.state.starts).toBe(2);
  });
});

describe("loop runner — lock (ADR-010)", () => {
  test("a live loop.pid blocks the start with a clear error", async () => {
    const h = harness([{ signal: { signal: "DONE", reason: "x" } }], { liveHolder: 999 });
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock, { isAlive: (pid) => pid === 999 });

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.LOCKED);
    expect(find(emitted, "error")[0].payload.message).toContain("already running");
    expect(find(emitted, "error")[0].payload.message).toContain("999");
    // The run never started an iteration and did not clobber the holder's lock.
    expect(h.state.starts).toBe(0);
    expect(h.state.lockPid).toBe(999);
    expect(h.state.exitCode).toBeNull();
  });

  test("a stale loop.pid is replaced and the lock released with loop.exit on exit", async () => {
    const h = harness([{ signal: { signal: "DONE", reason: "done" } }], { liveHolder: 111 });
    const clock = fakeClock();
    // 111 is not alive → stale.
    const { deps } = makeDeps(h, clock, { isAlive: () => false });

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(h.state.starts).toBe(1);
    expect(h.state.exitCode).toBe(EXIT.OK); // loop.exit written
    expect(h.state.lockPid).toBeNull(); // lock released
  });

  test("caffeinate is held for the run and stopped at the end", async () => {
    const h = harness([{ signal: { signal: "DONE", reason: "done" } }]);
    const clock = fakeClock();
    const { deps, caffeinate } = makeDeps(h, clock);

    await runLoop(payload(), deps);

    expect(caffeinate.started).toBe(true);
    expect(caffeinate.stopped).toBe(true);
  });
});

describe("loop runner — retries and usage limits (ADR-010)", () => {
  test("a transient error is retried at 60s then 300s, emitting run_waiting", async () => {
    // Fail transiently twice, then succeed with CONTINUE→DONE.
    const h = harness([
      { throws: "boom", output: "API Error: Overloaded" },
      { throws: "boom", output: "API Error: Overloaded" },
      { signal: { signal: "DONE", reason: "recovered" } },
    ]);
    const clock = fakeClock();
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("recovered");
    // Two waits, at the plugin's delays.
    expect(clock.waits).toEqual([60_000, 300_000]);
    const waiting = find(emitted, "run_waiting");
    expect(waiting.map((w) => w.payload.reason)).toEqual(["retry", "retry"]);
    expect(h.state.starts).toBe(3);
  });

  test("a transient error beyond MAX_RETRIES stops the run", async () => {
    const h = harness([{ throws: "boom", output: "API Error: Overloaded" }]); // always transient
    const clock = fakeClock();
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.CLAUDE_ERROR);
    expect(h.state.starts).toBe(3); // initial + 2 retries
    expect(clock.waits).toEqual([60_000, 300_000]);
  });

  test("a usage-limit message waits until the parsed reset and reruns the iteration", async () => {
    // now = 2026-12-05 10:00 UTC; reset at 11am UTC → wait ≈ 1h + 60s.
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    const h = harness([
      { throws: "limit", output: "You've hit your usage limit · resets 11am (UTC)" },
      { signal: { signal: "DONE", reason: "after wait" } },
    ]);
    const clock = fakeClock(now);
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("after wait");
    expect(h.state.starts).toBe(2); // the iteration was rerun, not counted as a retry
    const waiting = find(emitted, "run_waiting");
    expect(waiting).toHaveLength(1);
    expect(waiting[0].payload.reason).toBe("usage_limit");
    expect(waiting[0].payload.until).toBe(Date.UTC(2026, 11, 5, 11, 0, 0) + 60_000);
  });

  test("STOP during a usage-limit wait ends the run", async () => {
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    const h = harness([{ throws: "limit", output: "You've hit your usage limit · resets 11am (UTC)" }]);
    const clock = fakeClock(now);
    // On the first wait slice, raise STOP so the wait loop exits.
    const { deps } = makeDeps(h, clock, {
      sleep: async (ms) => {
        clock.waits.push(ms);
        clock.advance(ms);
        h.state.stop = true;
      },
    });

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    expect(result.reason).toBe("stopped");
    expect(h.state.starts).toBe(1); // never rerun
  });

  test("a usage limit that resets after the deadline stops with the limit reason", async () => {
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    // 1h max → deadline 11:00; reset at 3pm is well past it.
    const h = harness([{ throws: "limit", output: "You've hit your usage limit · resets 3pm (UTC)" }]);
    const clock = fakeClock(now);
    const { deps } = makeDeps(h, clock);

    const result = await runLoop(payload({ max_hours: 1 }), deps);

    expect(result.code).toBe(EXIT.LIMIT);
    expect(result.reason).toContain("usage limit resets after the time limit");
    expect(h.state.starts).toBe(1);
  });

  test("an unparsable usage-limit waits a flat 30 minutes", async () => {
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    const h = harness([
      { throws: "limit", output: "You've hit your usage limit (no time given)" },
      { signal: { signal: "DONE", reason: "after flat wait" } },
    ]);
    const clock = fakeClock(now);
    const { deps, emitted } = makeDeps(h, clock);

    const result = await runLoop(payload(), deps);

    expect(result.code).toBe(EXIT.OK);
    const waiting = find(emitted, "run_waiting")[0];
    expect(waiting.payload.until).toBe(now + 30 * 60_000);
  });
});
