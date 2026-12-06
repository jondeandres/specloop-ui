import { describe, expect, test } from "vitest";

import type { Message } from "../protocol/codec.js";
import { createSpecHoldController, type SpecHoldOutput } from "./specHold.js";
import { BASH_DENY_MESSAGE, REJECT_MESSAGE } from "./specProposal.js";

const SPEC = "line one\nline two\nline three\n";

/** The permission decision in a hook output, or null if it made no decision. */
function decisionOf(out: SpecHoldOutput): { permissionDecision: string; permissionDecisionReason: string } | null {
  return "hookSpecificOutput" in out ? out.hookSpecificOutput : null;
}

describe("spec-hold PreToolUse hook", () => {
  test("makes no decision for an Edit that does not target the spec", async () => {
    const emitted: Message[] = [];
    const { hook } = createSpecHoldController((m) => emitted.push(m), () => SPEC);
    const out = await hook({ tool_name: "Edit", tool_input: { file_path: "src/app.ts", old_string: "a", new_string: "b" } });
    // No decision: the workspace permission rules and canUseTool apply (ADR-013).
    expect(out).toEqual({});
    expect(emitted).toHaveLength(0);
  });

  test("makes no decision for an unrelated tool", async () => {
    const emitted: Message[] = [];
    const { hook } = createSpecHoldController((m) => emitted.push(m), () => SPEC);
    expect(await hook({ tool_name: "Read", tool_input: { file_path: "docs/spec.md" } })).toEqual({});
    expect(await hook({ tool_name: "Grep", tool_input: {} })).toEqual({});
    expect(emitted).toHaveLength(0);
  });

  test("holds a spec Edit: emits a proposal with before/after and waits", async () => {
    const emitted: Message[] = [];
    const ctrl = createSpecHoldController((m) => emitted.push(m), () => SPEC);

    const pending = ctrl.hook({
      tool_name: "Edit",
      tool_input: { file_path: "docs/spec.md", old_string: "line two", new_string: "LINE TWO (edited)" },
    });

    // A proposal is emitted immediately, before any decision.
    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe("spec_proposal");
    const payload = (emitted[0] as Extract<Message, { type: "spec_proposal" }>).payload;
    expect(payload.path).toBe("docs/spec.md");
    expect(payload.before).toBe(SPEC);
    expect(payload.after).toBe("line one\nLINE TWO (edited)\nline three\n");

    // Still pending until the host decides.
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    // Accept → permissionDecision "allow".
    ctrl.decide(true, "");
    const out = await pending;
    expect(decisionOf(out)).toEqual({ hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "" });
  });

  test("reject denies the held edit with the message as the reason", async () => {
    const ctrl = createSpecHoldController(() => {}, () => SPEC);
    const pending = ctrl.hook({ tool_name: "Edit", tool_input: { file_path: "docs/spec.md", old_string: "line one", new_string: "ONE" } });
    ctrl.decide(false, REJECT_MESSAGE);
    const out = await pending;
    expect(decisionOf(out)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: REJECT_MESSAGE });
  });

  test("an empty reject message falls back to the default", async () => {
    const ctrl = createSpecHoldController(() => {}, () => SPEC);
    const pending = ctrl.hook({ tool_name: "Write", tool_input: { file_path: "docs/spec.md", content: "new" } });
    ctrl.decide(false, "");
    expect(decisionOf(await pending)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: REJECT_MESSAGE });
  });

  test("holds a MultiEdit on the spec, computing the chained after", async () => {
    const emitted: Message[] = [];
    const ctrl = createSpecHoldController((m) => emitted.push(m), () => SPEC);
    void ctrl.hook({
      tool_name: "MultiEdit",
      tool_input: { file_path: "docs/spec.md", edits: [{ old_string: "line one", new_string: "ONE" }, { old_string: "line three", new_string: "THREE" }] },
    });
    const payload = (emitted[0] as Extract<Message, { type: "spec_proposal" }>).payload;
    expect(payload.after).toBe("ONE\nline two\nTHREE\n");
  });

  test("denies a Bash command that writes the spec", async () => {
    const emitted: Message[] = [];
    const { hook } = createSpecHoldController((m) => emitted.push(m), () => SPEC);
    const out = await hook({ tool_name: "Bash", tool_input: { command: "sed -i 's/a/b/' docs/spec.md" } });
    expect(decisionOf(out)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: BASH_DENY_MESSAGE });
    expect(emitted).toHaveLength(0);
  });

  test("makes no decision for a Bash command that only reads the spec", async () => {
    const { hook } = createSpecHoldController(() => {}, () => SPEC);
    expect(await hook({ tool_name: "Bash", tool_input: { command: "cat docs/spec.md | head -5" } })).toEqual({});
  });

  test("aborting a held edit denies it so it never goes through", async () => {
    // A cancel during a held edit resolves it as deny (acceptance criterion 4).
    const ctrl = createSpecHoldController(() => {}, () => SPEC);
    const pending = ctrl.hook({ tool_name: "Edit", tool_input: { file_path: "docs/spec.md", old_string: "line one", new_string: "ONE" } });
    ctrl.abort();
    expect(decisionOf(await pending)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: REJECT_MESSAGE });
  });

  test("decide and abort are no-ops when nothing is waiting", () => {
    const ctrl = createSpecHoldController(() => {}, () => SPEC);
    expect(() => ctrl.decide(true, "")).not.toThrow();
    expect(() => ctrl.abort()).not.toThrow();
  });

  test("tolerates a non-object tool_input", async () => {
    const { hook } = createSpecHoldController(() => {}, () => SPEC);
    expect(await hook({ tool_name: "Edit", tool_input: null })).toEqual({});
    expect(await hook({ tool_name: "Bash", tool_input: "not an object" })).toEqual({});
  });
});
