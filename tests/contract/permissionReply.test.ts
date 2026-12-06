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
// This test drives every allow/deny the sidecar's policies can return through a
// schema mirroring the CLI's reply validation (updatedInput REQUIRED on allow) and
// asserts they all pass — and that a bare allow fails the same schema, so the shape
// the CLI rejects can never come back.

import { expect, test } from "vitest";

import { createQuestionController, type PermissionResult } from "../../sidecar/src/policy/questions";
import { createProposalController } from "../../sidecar/src/policy/specProposal";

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

test("spec-proposal policy — every reply satisfies the schema", async () => {
  const controller = createProposalController(
    () => {},
    () => "# Spec\n",
  );

  // Bash that does not touch the spec → allow (input echoed).
  const bashOk = await controller.canUseTool("Bash", { command: "ls" });
  expect(validateReply(bashOk)).toEqual({ ok: true });
  expect(bashOk).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });

  // Bash that writes the spec → deny (ADR-003).
  const bashDeny = await controller.canUseTool("Bash", { command: "echo x > docs/spec.md" });
  expect(validateReply(bashDeny)).toEqual({ ok: true });
  expect(bashDeny).toMatchObject({ behavior: "deny" });

  // A non-Edit/Write tool → allow (input echoed).
  const other = await controller.canUseTool("Read", { file_path: "README.md" });
  expect(validateReply(other)).toEqual({ ok: true });
  expect(other).toEqual({ behavior: "allow", updatedInput: { file_path: "README.md" } });

  // An Edit that does NOT target the spec → allow (input echoed).
  const editOther = await controller.canUseTool("Edit", { file_path: "docs/other.md", old_string: "a", new_string: "b" });
  expect(validateReply(editOther)).toEqual({ ok: true });
  expect(editOther).toMatchObject({ behavior: "allow", updatedInput: { file_path: "docs/other.md" } });

  // An Edit targeting the spec is held; accepting echoes the original input.
  const specInput = { file_path: "docs/spec.md", old_string: "Spec", new_string: "Spec v2" };
  const held = controller.canUseTool("Edit", specInput);
  controller.decide(true, "");
  const accepted = await held;
  expect(validateReply(accepted)).toEqual({ ok: true });
  expect(accepted).toEqual({ behavior: "allow", updatedInput: specInput });

  // Rejecting a spec edit → deny with the reject message.
  const held2 = controller.canUseTool("Write", { file_path: "docs/spec.md", content: "new" });
  controller.decide(false, "");
  const rejected = await held2;
  expect(validateReply(rejected)).toEqual({ ok: true });
  expect(rejected).toMatchObject({ behavior: "deny" });
});
