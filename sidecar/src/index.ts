// Agent sidecar entry point (R2, ADR-001/008). Talks to the Rust supervisor
// with JSON lines over stdio (one Envelope per line). On startup it announces
// `ready`; then for each host `chat` it runs a plan turn through the Agent SDK's
// `query()`, streaming `chat_delta`s and a final `chat_done`; a host `cancel`
// aborts the in-flight turn for that session.
//
// Sessions are keyed by `Envelope.session` (the project path). The host sends at
// most one turn per session at a time and stores the resumed SDK id, so this
// process is stateless beyond the in-flight turn's AbortController.

import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stdin, stdout } from "node:process";

import { query } from "@anthropic-ai/claude-agent-sdk";

import { decode, encode, envelope, PROTOCOL_VERSION } from "./protocol/codec.js";
import type { Envelope } from "./protocol/Envelope.js";
import type { Message } from "./protocol/codec.js";
import { runPlanTurn, type QueryFn } from "./sessions/plan.js";
import { createPlanPolicy, type PlanPolicy } from "./policy/plan.js";
import type { ReadFileFn } from "./policy/specProposal.js";
import { runLoop } from "./loop/runner.js";
import type { RunQuestionController } from "./loop/questions.js";
import { listClaudeChildren, productionDeps, stampFor } from "./loop/deps.js";
import { startUnblock } from "./sessions/unblock.js";

/** Where the sidecar's handler sends envelope lines (stdout in production). */
export type LineSink = (line: string) => void;

/** Builds the per-turn workspace file reader (the spec diff's `before`) from a cwd. */
export type MakeReadFile = (cwd: string) => ReadFileFn;

/** The real reader: read a workspace-relative file under `cwd`; "" if absent. */
function readFileUnderCwd(cwd: string): ReadFileFn {
  return (relativePath) => {
    try {
      return readFileSync(join(cwd, relativePath), "utf8");
    } catch {
      return "";
    }
  };
}

/**
 * Build the sidecar's message handler over an injected `query` and line sink.
 * Separating this from the stdio plumbing lets a test drive the protocol
 * directly (feed lines in, assert the lines out) with a recorded SDK stream.
 * `makeReadFile` builds the spec reader for the proposal diff (R4); defaults to
 * reading under the turn's `cwd`, injectable so a test need not touch the disk.
 *
 * Returns `{ announceReady, handleLine }`: call `announceReady()` once at
 * startup, then `handleLine(line)` for each stdin line.
 */
export function createHandler(queryFn: QueryFn, sink: LineSink, makeReadFile: MakeReadFile = readFileUnderCwd) {
  // Each session's in-flight turn: the AbortController (so `cancel` aborts it)
  // and the plan policy (so an `answer`/`proposal_decision` resolves a held call
  // and a `cancel` tears any pending hold down too).
  const inFlight = new Map<string, { controller: AbortController; policy: PlanPolicy }>();
  // Each session's in-flight build loop (task 026): its stop controller (so a
  // `run_stop` ends the run after the current iteration) and its question
  // controller (so an `answer_run` resolves a mid-run `AskUserQuestion`, R9).
  // One run per session.
  const runs = new Map<string, { stop: AbortController; questions?: RunQuestionController }>();

  function emitFor(id: string, session: string | null, message: Message): void {
    sink(encode(envelope(id, session, message)));
  }

  function announceReady(): void {
    emitFor("boot", null, { type: "ready", payload: { protocol: PROTOCOL_VERSION } });
  }

  /** Handle one stdin line. Returns the parsed envelope (or null if unparseable). */
  function handleLine(line: string): Envelope | null {
    const trimmed = line.trim();
    if (trimmed.length === 0) return null;
    let env: Envelope;
    try {
      env = decode(trimmed);
    } catch {
      // A line we cannot parse is not addressable to any session; drop it.
      return null;
    }
    const session = env.session ?? null;

    if (env.type === "chat") {
      const controller = new AbortController();
      const emit = (message: Message) => emitFor(env.id, session, message);
      // Questions and spec proposals are emitted on this turn's id/session; the
      // host replies (answer / proposal_decision) on the same id (R4/R9).
      const policy = createPlanPolicy(emit, makeReadFile(env.payload.cwd));
      if (session) inFlight.set(session, { controller, policy });
      // canUseTool holds AskUserQuestion (R9); the spec hold is a PreToolUse hook
      // so the workspace's `Edit(docs/**)` allow cannot bypass it (R4, ADR-013).
      void runPlanTurn(
        queryFn,
        env.payload,
        emit,
        controller,
        policy.questions.canUseTool,
        policy.proposals.hook,
      ).finally(() => {
        if (session && inFlight.get(session)?.controller === controller) inFlight.delete(session);
      });
    } else if (env.type === "answer") {
      // Deliver the answer to the turn's held `AskUserQuestion` call. The wire
      // type marks values optional (ts-rs); the host always sends strings.
      const answers = env.payload.answers as Record<string, string>;
      if (session) inFlight.get(session)?.policy.questions.provideAnswer(answers);
    } else if (env.type === "proposal_decision") {
      // Accept/reject the turn's held spec `Edit`/`Write` (R4).
      const { accept, message } = env.payload;
      if (session) inFlight.get(session)?.policy.proposals.decide(accept, message);
    } else if (env.type === "cancel") {
      const turn = session ? inFlight.get(session) : undefined;
      // Abort the turn and release any held question/proposal.
      turn?.policy.questions.abort();
      turn?.policy.proposals.abort();
      turn?.controller.abort();
    } else if (env.type === "run_start") {
      // Start the build loop for this project (R7). Events (run_started,
      // iteration_*, run_waiting, run_ended, run_question) go out on this
      // envelope's id/session.
      if (!session || runs.has(session)) return env;
      const stop = new AbortController();
      const entry: { stop: AbortController; questions?: RunQuestionController } = { stop };
      runs.set(session, entry);
      const emit = (message: Message) => emitFor(env.id, session, message);
      const deps = productionDeps(env.payload.cwd, queryFn, emit);
      void runLoop(env.payload, deps, stop.signal, (controller) => {
        entry.questions = controller;
      }).finally(() => {
        if (runs.get(session) === entry) runs.delete(session);
      });
    } else if (env.type === "run_stop") {
      // Stop the run after its current iteration (also honoured via files/STOP).
      if (session) runs.get(session)?.stop.abort();
    } else if (env.type === "answer_run") {
      // Deliver the user's answer to a mid-run `AskUserQuestion` (R9), so the
      // held iteration (run or unblock session) continues.
      const answers = env.payload.answers as Record<string, string>;
      if (session) runs.get(session)?.questions?.provideAnswer(answers);
    } else if (env.type === "unblock_start") {
      // Start an unblock session (R9, S7d): one `/specloop:unblock` turn whose
      // questions use the same `run_question` path. Shares the `runs` map slot so
      // `answer_run`/`cancel`/`run_stop` reach it; no `files/loop.pid` lock.
      if (!session || runs.has(session)) return env;
      const emit = (message: Message) => emitFor(env.id, session, message);
      const stamp = stampFor(Date.now());
      const unblock = startUnblock(queryFn, env.payload, emit, stamp, listClaudeChildren);
      const stop = new AbortController();
      const slot = { stop, questions: unblock.questions };
      runs.set(session, slot);
      // A `run_stop`/`cancel` aborts the session; it always ends with `run_ended`,
      // so drop the slot when it finishes.
      stop.signal.addEventListener("abort", () => unblock.stop(), { once: true });
      void unblock.done.finally(() => {
        if (runs.get(session) === slot) runs.delete(session);
      });
    }
    return env;
  }

  return { announceReady, handleLine };
}

/**
 * Run the sidecar loop over stdio. `queryFn` is injected so a test (or the smoke
 * harness) can supply its own `query`; `main()` wires the real SDK.
 */
export function run(queryFn: QueryFn): void {
  const { announceReady, handleLine } = createHandler(queryFn, (line) => stdout.write(line + "\n"));
  announceReady();
  const rl = createInterface({ input: stdin });
  rl.on("line", handleLine);
}

/** Real entry point: run the loop with the SDK's `query()`. */
export function main(): void {
  run(query as unknown as QueryFn);
}

// `node sidecar/dist/index.js` runs the sidecar. Guarded so importing the module
// (tests) does not start the stdio loop.
if (process.argv[1] && process.argv[1].endsWith("index.js")) {
  main();
}
