import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, expect, test } from "vitest";

import type { Message } from "../protocol/codec.js";
import type { ChatPayload } from "../protocol/ChatPayload.js";
import { planOptions, runPlanTurn, type QueryFn, type SdkMessage } from "./plan.js";

// A recorded SDK stream (design.md → Validation layer 2: the SDK is the faked
// boundary). The fixture is a JSONL of real-shaped SDK messages.
const sdkDir = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures/sdk");

function recordedStream(file: string): SdkMessage[] {
  return readFileSync(join(sdkDir, file), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as SdkMessage);
}

/**
 * A fake `query()` that replays recorded SDK messages. It records the options
 * it was called with so the tests can assert `resume`, `cwd`, etc. were passed.
 * It respects the abort controller: once aborted it throws an `AbortError`
 * mid-stream, exactly as the real SDK's iterator does.
 */
function fakeQuery(messages: SdkMessage[]): QueryFn & { calls: Array<{ prompt: string; options: unknown }> } {
  const fn = (async function* (params: Parameters<QueryFn>[0]) {
    fn.calls.push({ prompt: params.prompt, options: params.options });
    for (const message of messages) {
      if (params.options.abortController.signal.aborted) {
        const err = new Error("Operation aborted");
        err.name = "AbortError";
        throw err;
      }
      yield message;
    }
  }) as QueryFn & { calls: Array<{ prompt: string; options: unknown }> };
  fn.calls = [];
  return fn;
}

function basePayload(over: Partial<ChatPayload> = {}): ChatPayload {
  return {
    text: "Add an R12 UI section",
    cwd: "/ws/project",
    claude_path: "/usr/local/bin/claude",
    resume: null,
    ...over,
  };
}

describe("plan session", () => {
  test("streams assistant text as chat_delta, then chat_done with the session id", async () => {
    const query = fakeQuery(recordedStream("plan-turn.jsonl"));
    const out: Message[] = [];

    await runPlanTurn(query, basePayload(), (m) => out.push(m));

    // The deltas arrive in order; tool-use/system/assistant messages are not surfaced.
    const deltas = out.filter((m) => m.type === "chat_delta").map((m) => (m as any).payload.text);
    expect(deltas).toEqual(["Hello", ", ", "world"]);

    // Exactly one chat_done, last, carrying the SDK session id to persist.
    const done = out.filter((m) => m.type === "chat_done");
    expect(done).toHaveLength(1);
    expect(out[out.length - 1]).toBe(done[0]);
    expect((done[0] as any).payload.session_id).toBe("sess-abc");

    // No error on a clean turn.
    expect(out.some((m) => m.type === "error")).toBe(false);
  });

  test("passes the stored session id as resume so context survives a restart", async () => {
    const query = fakeQuery(recordedStream("plan-turn.jsonl"));
    await runPlanTurn(query, basePayload({ resume: "sess-prev" }), () => {});

    expect(query.calls).toHaveLength(1);
    const options = query.calls[0].options as ReturnType<typeof planOptions>;
    expect(options.resume).toBe("sess-prev");
    expect(options.cwd).toBe("/ws/project");
    expect(options.pathToClaudeCodeExecutable).toBe("/usr/local/bin/claude");
    expect(options.settingSources).toEqual(["user", "project"]);
    expect(options.includePartialMessages).toBe(true);
  });

  test("omits resume on the first turn (no stored id)", async () => {
    const query = fakeQuery(recordedStream("plan-turn.jsonl"));
    await runPlanTurn(query, basePayload({ resume: null }), () => {});
    const options = query.calls[0].options as ReturnType<typeof planOptions>;
    expect(options.resume).toBeUndefined();
  });

  test("registers the spec-hold PreToolUse hook with onFailure block (ADR-013)", () => {
    const specHold = async () => ({});
    const options = planOptions(basePayload(), new AbortController(), undefined, specHold);
    const matchers = options.hooks?.PreToolUse;
    expect(matchers).toHaveLength(1);
    const [matcher] = matchers!;
    expect(matcher.matcher).toBe("Edit|Write|MultiEdit|Bash");
    expect(matcher.hooks).toEqual([specHold]);
    // onFailure "block" so a failed/timed-out hook never lets the edit through.
    expect(matcher.onFailure).toBe("block");
    expect(matcher.timeout).toBeGreaterThan(0);
  });

  test("omits hooks when no spec-hold hook is supplied", () => {
    const options = planOptions(basePayload(), new AbortController());
    expect(options.hooks).toBeUndefined();
  });

  test("cancel aborts the turn without emitting an error", async () => {
    const query = fakeQuery(recordedStream("plan-turn.jsonl"));
    const out: Message[] = [];
    const controller = new AbortController();
    // Abort before the turn runs: the fake throws AbortError on the first pull.
    controller.abort();

    await runPlanTurn(query, basePayload(), (m) => out.push(m), controller);

    expect(out.some((m) => m.type === "error")).toBe(false);
    expect(out.some((m) => m.type === "chat_done")).toBe(false);
  });

  test("a genuine SDK failure surfaces one error message", async () => {
    const query: QueryFn = async function* () {
      throw new Error("claude exited with code 1");
    };
    const out: Message[] = [];
    await runPlanTurn(query, basePayload(), (m) => out.push(m));

    const errors = out.filter((m) => m.type === "error");
    expect(errors).toHaveLength(1);
    expect((errors[0] as any).payload.message).toContain("claude exited with code 1");
    expect(out.some((m) => m.type === "chat_done")).toBe(false);
  });
});
