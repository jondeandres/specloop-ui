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
import { stdin, stdout } from "node:process";

import { query } from "@anthropic-ai/claude-agent-sdk";

import { decode, encode, envelope, PROTOCOL_VERSION } from "./protocol/codec.js";
import type { Envelope } from "./protocol/Envelope.js";
import type { Message } from "./protocol/codec.js";
import { runPlanTurn, type QueryFn } from "./sessions/plan.js";

/** Where the sidecar's handler sends envelope lines (stdout in production). */
export type LineSink = (line: string) => void;

/**
 * Build the sidecar's message handler over an injected `query` and line sink.
 * Separating this from the stdio plumbing lets a test drive the protocol
 * directly (feed lines in, assert the lines out) with a recorded SDK stream.
 *
 * Returns `{ announceReady, handleLine }`: call `announceReady()` once at
 * startup, then `handleLine(line)` for each stdin line.
 */
export function createHandler(queryFn: QueryFn, sink: LineSink) {
  // The AbortController of each session's in-flight turn, so `cancel` can abort it.
  const inFlight = new Map<string, AbortController>();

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
      if (session) inFlight.set(session, controller);
      void runPlanTurn(queryFn, env.payload, (message) => emitFor(env.id, session, message), controller).finally(
        () => {
          if (session && inFlight.get(session) === controller) inFlight.delete(session);
        },
      );
    } else if (env.type === "cancel") {
      if (session) inFlight.get(session)?.abort();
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
