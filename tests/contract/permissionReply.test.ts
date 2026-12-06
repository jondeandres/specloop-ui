// Permission-reply contract (R2/R4/R9, task 033, C005).
//
// The installed `claude` (2.1.197) validates the SDK host's permission reply and,
// whenever `behavior === "allow"`, checks `updatedInput` against the tool's own
// input schema. A bare `{ behavior: "allow" }` (no `updatedInput`) therefore makes
// the tool call fail with "InputValidationError: permission handler updatedInput
// failed schema for <tool>". The SDK's own `PermissionResult` type marks
// `updatedInput` optional, so the sidecar compiled but every bare allow broke at
// runtime (a fresh plan chat could not create docs/spec.md nor Write any file).
//
// This test drives every allow/deny the sidecar's canUseTool policy can return
// through a schema mirroring the CLI's reply validation (updatedInput REQUIRED on
// allow) and asserts they all pass — and that a bare allow fails the same schema,
// so the shape the CLI rejects can never come back.
//
// Spec edits are decided by the PreToolUse spec-hold hook instead (task 034,
// ADR-013), so its outputs are checked against the hook-output shape: `{}` (no
// decision) or `hookSpecificOutput` with hookEventName "PreToolUse" and a
// permissionDecision allow/deny (deny with a non-empty reason).

import { expect, test } from "vitest";

import { createQuestionController, type PermissionResult } from "../../sidecar/src/policy/questions";
import { createSpecHoldController } from "../../sidecar/src/policy/specHold";

/**
 * A reply the CLI accepts (mirrors the control-protocol union AND the extra
 * updatedInput check the CLI runs on allow): allow carries an `updatedInput`
 * object; deny carries a non-empty `message` string.
 */
function validateReply(reply: unknown): { ok: true } | { ok: false; reason: string } {
  if (typeof reply !== "object" || reply === null) return { ok: false, reason: "not an object" };
  const r = reply as Record<string, unknown>;
  if (r.behavior === "allow") {
    // The CLI validates updatedInput against the tool's input schema on allow; a
    // missing/undefined value fails it. Require a plain object here.
    if (typeof r.updatedInput !== "object" || r.updatedInput === null || Array.isArray(r.updatedInput)) {
      return { ok: false, reason: "allow without an updatedInput object" };
    }
    return { ok: true };
  }
  if (r.behavior === "deny") {
    if (typeof r.message !== "string" || r.message.length === 0) {
      return { ok: false, reason: "deny without a message" };
    }
    return { ok: true };
  }
  return { ok: false, reason: `unknown behavior ${String(r.behavior)}` };
}

const TOOL_INPUT = { file_path: "docs/foo.md", content: "x" };

test("the schema rejects a bare allow (the shape the CLI fails on)", () => {
  const bare = { behavior: "allow" } as unknown as PermissionResult;
  const v = validateReply(bare);
  expect(v.ok).toBe(false);
});

test("the schema accepts an allow that carries updatedInput", () => {
  expect(validateReply({ behavior: "allow", updatedInput: TOOL_INPUT }).ok).toBe(true);
});

test("question policy — every reply satisfies the schema", async () => {
  const controller = createQuestionController(() => {});

  // A non-question tool is allowed immediately, echoing its input.
  const allow = await controller.canUseTool("Bash", { command: "ls" });
  expect(validateReply(allow)).toEqual({ ok: true });
  expect(allow).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });

  // An AskUserQuestion is held, then answered → allow with updatedInput.
  const input = { questions: [{ question: "A?", header: "H", options: [{ label: "x", description: "" }] }] };
  const held = controller.canUseTool("AskUserQuestion", input);
  controller.provideAnswer({ "A?": "x" });
  const answered = await held;
  expect(validateReply(answered)).toEqual({ ok: true });
  expect(answered).toMatchObject({ behavior: "allow" });
});

/** A PreToolUse hook output the CLI accepts: no decision, or a well-formed allow/deny. */
function validateHookOutput(output: unknown): { ok: true } | { ok: false; reason: string } {
  if (typeof output !== "object" || output === null) return { ok: false, reason: "not an object" };
  const o = output as Record<string, unknown>;
  if (Object.keys(o).length === 0) return { ok: true };
  const h = o.hookSpecificOutput as Record<string, unknown> | undefined;
  if (typeof h !== "object" || h === null) return { ok: false, reason: "no hookSpecificOutput" };
  if (h.hookEventName !== "PreToolUse") return { ok: false, reason: "hookEventName is not PreToolUse" };
  if (h.permissionDecision === "allow") return { ok: true };
  if (h.permissionDecision === "deny") {
    if (typeof h.permissionDecisionReason !== "string" || h.permissionDecisionReason.length === 0) {
      return { ok: false, reason: "deny without a reason" };
    }
    return { ok: true };
  }
  return { ok: false, reason: `unknown permissionDecision ${String(h.permissionDecision)}` };
}

test("the hook schema rejects a deny without a reason", () => {
  const bad = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "" } };
  expect(validateHookOutput(bad).ok).toBe(false);
});

test("spec-hold hook — every output satisfies the hook schema", async () => {
  const controller = createSpecHoldController(
    () => {},
    () => "# Spec\n",
  );
  const hook = (tool_name: string, tool_input: unknown) => controller.hook({ tool_name, tool_input });

  // No decision for tools the hold does not concern.
  for (const [tool, input] of [
    ["Bash", { command: "ls" }],
    ["Bash", { command: "cat docs/spec.md" }],
    ["Read", { file_path: "README.md" }],
    ["Edit", { file_path: "docs/other.md", old_string: "a", new_string: "b" }],
  ] as const) {
    const out = await hook(tool, input);
    expect(validateHookOutput(out)).toEqual({ ok: true });
    expect(out).toEqual({});
  }

  // Bash that writes the spec → deny (ADR-003/013).
  const bashDeny = await hook("Bash", { command: "echo x > docs/spec.md" });
  expect(validateHookOutput(bashDeny)).toEqual({ ok: true });
  expect(bashDeny).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });

  // A held spec Edit, accepted → allow.
  const held = hook("Edit", { file_path: "docs/spec.md", old_string: "Spec", new_string: "Spec v2" });
  controller.decide(true, "");
  const accepted = await held;
  expect(validateHookOutput(accepted)).toEqual({ ok: true });
  expect(accepted).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });

  // A held spec Write, rejected → deny with the reject message.
  const held2 = hook("Write", { file_path: "docs/spec.md", content: "new" });
  controller.decide(false, "");
  const rejected = await held2;
  expect(validateHookOutput(rejected)).toEqual({ ok: true });
  expect(rejected).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });

  // A held spec edit whose turn is cancelled → deny.
  const held3 = hook("Write", { file_path: "docs/spec.md", content: "new" });
  controller.abort();
  const aborted = await held3;
  expect(validateHookOutput(aborted)).toEqual({ ok: true });
  expect(aborted).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
});
