import { describe, expect, test } from "vitest";

import { createHandler } from "./index.js";
import { decode, encode, envelope } from "./protocol/codec.js";
import type { Envelope } from "./protocol/Envelope.js";
import type { SdkMessage, QueryFn } from "./sessions/plan.js";

// A fake `query()` yielding a fixed stream; honours the abort controller so a
// `cancel` ends the turn without a `chat_done`.
function fakeQuery(messages: SdkMessage[]): QueryFn {
  return async function* (params) {
    for (const message of messages) {
      if (params.options.abortController.signal.aborted) {
        const err = new Error("Operation aborted");
        err.name = "AbortError";
        throw err;
      }
      yield message;
    }
  };
}

const streamed: SdkMessage[] = [
  { type: "stream_event", session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } } },
  { type: "result", subtype: "success", session_id: "s1" },
];

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

// The spec-hold PreToolUse hook output shape (ADR-013): a permission decision or
// an empty object (no decision). These two helpers let the fake query fire the
// registered hook and read its decision the way the SDK would.
type HookOut = { hookSpecificOutput?: { permissionDecision: "allow" | "deny"; permissionDecisionReason: string } };

function callSpecHold(options: unknown, toolName: string, toolInput: Record<string, unknown>): Promise<HookOut> {
  const hooks = (options as { hooks?: { PreToolUse: { hooks: Array<(i: { tool_name: string; tool_input: unknown }, id: string | undefined, o: { signal: AbortSignal }) => Promise<HookOut>> }[] } }).hooks!;
  return hooks.PreToolUse[0].hooks[0]({ tool_name: toolName, tool_input: toolInput }, "tool-1", { signal: new AbortController().signal });
}

function decisionText(result: HookOut): string {
  const d = result.hookSpecificOutput;
  if (!d) return "no decision";
  return d.permissionDecision === "allow" ? "allowed" : `denied: ${d.permissionDecisionReason}`;
}

describe("sidecar handler", () => {
  test("announces ready (sessionless) on startup", () => {
    const out: Envelope[] = [];
    const { announceReady } = createHandler(fakeQuery(streamed), (line) => out.push(decode(line)));
    announceReady();
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe("ready");
    expect(out[0].session).toBeNull();
  });

  test("routes a chat turn back under its session id and request id", async () => {
    const out: Envelope[] = [];
    const { handleLine } = createHandler(fakeQuery(streamed), (line) => out.push(decode(line)));

    handleLine(encode(envelope("req-7", "plan", { type: "chat", payload: { text: "hey", cwd: "/ws", claude_path: "/c", resume: null } })));
    await flush();

    const forPlan = out.filter((e) => e.session === "plan");
    expect(forPlan.map((e) => e.type)).toEqual(["chat_delta", "chat_done"]);
    expect(forPlan.every((e) => e.id === "req-7")).toBe(true);
    // The reply did not leak onto another session.
    expect(out.some((e) => e.session && e.session !== "plan")).toBe(false);
  });

  test("cancel aborts the in-flight turn for that session", async () => {
    // A query that waits for the abort before yielding anything.
    const query: QueryFn = async function* (params) {
      await new Promise<void>((resolve) => {
        if (params.options.abortController.signal.aborted) resolve();
        else params.options.abortController.signal.addEventListener("abort", () => resolve());
      });
      const err = new Error("Operation aborted");
      err.name = "AbortError";
      throw err;
    };
    const out: Envelope[] = [];
    const { handleLine } = createHandler(query, (line) => out.push(decode(line)));

    handleLine(encode(envelope("req-1", "plan", { type: "chat", payload: { text: "hey", cwd: "/ws", claude_path: "/c", resume: null } })));
    handleLine(encode(envelope("req-2", "plan", { type: "cancel" })));
    await flush();

    // Aborted: no chat_done and no error for the session.
    expect(out.some((e) => e.session === "plan" && (e.type === "chat_done" || e.type === "error"))).toBe(false);
  });

  test("routes an agent question out and the host's answer back into the turn", async () => {
    // A fake query that, mid-turn, calls canUseTool for AskUserQuestion and
    // streams the answer it receives, then finishes.
    const query: QueryFn = async function* (params) {
      const canUseTool = (params.options as { canUseTool?: (t: string, i: Record<string, unknown>) => Promise<{ behavior: string; updatedInput?: Record<string, unknown> }> }).canUseTool!;
      const result = await canUseTool("AskUserQuestion", {
        questions: [{ question: "Which?", header: "H", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }],
      });
      const answer = (result.updatedInput as { answers: Record<string, string> }).answers["Which?"];
      yield { type: "stream_event", session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: `picked ${answer}` } } };
      yield { type: "result", subtype: "success", session_id: "s1" };
    };

    const out: Envelope[] = [];
    const { handleLine } = createHandler(query, (line) => out.push(decode(line)));

    handleLine(encode(envelope("turn-9", "plan", { type: "chat", payload: { text: "go", cwd: "/ws", claude_path: "/c", resume: null } })));
    await flush();

    // The question is emitted on the turn's id/session, before any answer.
    const question = out.find((e) => e.type === "question");
    expect(question).toBeDefined();
    expect(question!.id).toBe("turn-9");
    expect(question!.session).toBe("plan");

    // The host answers on the same id; the turn continues and finishes.
    handleLine(encode(envelope("turn-9", "plan", { type: "answer", payload: { answers: { "Which?": "B" } } })));
    await flush();

    const deltas = out.filter((e) => e.type === "chat_delta").map((e) => (e as any).payload.text);
    expect(deltas).toEqual(["picked B"]);
    expect(out.some((e) => e.type === "chat_done")).toBe(true);
  });

  test("routes a spec proposal out and the host's accept back into the turn", async () => {
    // A query that, mid-turn, fires the spec-hold PreToolUse hook for an Edit on
    // the spec (the hold moved from canUseTool to a hook, ADR-013) and streams
    // the hook's permission decision, then finishes.
    const query: QueryFn = async function* (params) {
      const result = await callSpecHold(params.options, "Edit", {
        file_path: "docs/spec.md",
        old_string: "old",
        new_string: "new",
      });
      yield { type: "stream_event", session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: decisionText(result) } } };
      yield { type: "result", subtype: "success", session_id: "s1" };
    };

    const out: Envelope[] = [];
    // Inject a reader so the diff's `before` does not depend on disk.
    const { handleLine } = createHandler(query, (line) => out.push(decode(line)), () => () => "old spec");

    handleLine(encode(envelope("turn-4", "plan", { type: "chat", payload: { text: "edit it", cwd: "/ws", claude_path: "/c", resume: null } })));
    await flush();

    // The proposal is emitted on the turn's id/session, carrying before/after.
    const proposal = out.find((e) => e.type === "spec_proposal");
    expect(proposal).toBeDefined();
    expect(proposal!.id).toBe("turn-4");
    expect(proposal!.session).toBe("plan");
    expect((proposal as any).payload).toMatchObject({ path: "docs/spec.md", before: "old spec" });

    // The host accepts on the same id; the edit is allowed and the turn finishes.
    handleLine(encode(envelope("turn-4", "plan", { type: "proposal_decision", payload: { accept: true, message: "" } })));
    await flush();

    const deltas = out.filter((e) => e.type === "chat_delta").map((e) => (e as any).payload.text);
    expect(deltas).toEqual(["allowed"]);
    expect(out.some((e) => e.type === "chat_done")).toBe(true);
  });

  test("a rejected spec proposal denies the edit with the host's message", async () => {
    const query: QueryFn = async function* (params) {
      const result = await callSpecHold(params.options, "Write", { file_path: "/ws/docs/spec.md", content: "whole new spec" });
      yield { type: "stream_event", session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: decisionText(result) } } };
      yield { type: "result", subtype: "success", session_id: "s1" };
    };

    const out: Envelope[] = [];
    const { handleLine } = createHandler(query, (line) => out.push(decode(line)), () => () => "old spec");

    handleLine(encode(envelope("turn-5", "plan", { type: "chat", payload: { text: "rewrite", cwd: "/ws", claude_path: "/c", resume: null } })));
    await flush();
    expect(out.find((e) => e.type === "spec_proposal")).toBeDefined();

    handleLine(encode(envelope("turn-5", "plan", { type: "proposal_decision", payload: { accept: false, message: "The user rejected this spec edit." } })));
    await flush();

    const deltas = out.filter((e) => e.type === "chat_delta").map((e) => (e as any).payload.text);
    expect(deltas).toEqual(["denied: The user rejected this spec edit."]);
  });

  test("drops an unparseable line without throwing", () => {
    const { handleLine } = createHandler(fakeQuery(streamed), () => {});
    expect(() => handleLine("not json")).not.toThrow();
    expect(handleLine("not json")).toBeNull();
  });
});
