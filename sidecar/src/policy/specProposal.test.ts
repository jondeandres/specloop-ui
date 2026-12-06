import { describe, expect, test } from "vitest";

import type { Message } from "../protocol/codec.js";
import {
  BASH_DENY_MESSAGE,
  REJECT_MESSAGE,
  bashWritesSpec,
  computeAfter,
  createProposalController,
  targetsSpec,
} from "./specProposal.js";

const SPEC = "line one\nline two\nline three\n";

describe("spec-proposal policy", () => {
  test("allows an Edit that does not target the spec, with no proposal", async () => {
    const emitted: Message[] = [];
    const { canUseTool } = createProposalController((m) => emitted.push(m), () => SPEC);
    const input = { file_path: "src/app.ts", old_string: "a", new_string: "b" };
    const result = await canUseTool("Edit", input);
    // Allow echoes the original input so the CLI's updatedInput check passes (033).
    expect(result).toEqual({ behavior: "allow", updatedInput: input });
    expect(emitted).toHaveLength(0);
  });

  test("holds a spec Edit: emits a proposal with before/after and waits", async () => {
    const emitted: Message[] = [];
    const ctrl = createProposalController((m) => emitted.push(m), () => SPEC);

    const editInput = {
      file_path: "docs/spec.md",
      old_string: "line two",
      new_string: "LINE TWO (edited)",
    };
    const pending = ctrl.canUseTool("Edit", editInput);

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

    // Accept → allow, echoing the held input as updatedInput (033).
    ctrl.decide(true, "");
    await expect(pending).resolves.toEqual({ behavior: "allow", updatedInput: editInput });
  });

  test("reject denies the held Edit with the message", async () => {
    const ctrl = createProposalController(() => {}, () => SPEC);
    const pending = ctrl.canUseTool("Edit", { file_path: "docs/spec.md", old_string: "line one", new_string: "ONE" });
    ctrl.decide(false, REJECT_MESSAGE);
    await expect(pending).resolves.toEqual({ behavior: "deny", message: REJECT_MESSAGE });
  });

  test("an empty reject message falls back to the default", async () => {
    const ctrl = createProposalController(() => {}, () => SPEC);
    const pending = ctrl.canUseTool("Write", { file_path: "docs/spec.md", content: "new" });
    ctrl.decide(false, "");
    await expect(pending).resolves.toEqual({ behavior: "deny", message: REJECT_MESSAGE });
  });

  test("a Write proposal computes after as the whole new content", async () => {
    const emitted: Message[] = [];
    const ctrl = createProposalController((m) => emitted.push(m), () => SPEC);
    void ctrl.canUseTool("Write", { file_path: "/abs/ws/docs/spec.md", content: "brand new spec\n" });
    const payload = (emitted[0] as Extract<Message, { type: "spec_proposal" }>).payload;
    expect(payload.before).toBe(SPEC);
    expect(payload.after).toBe("brand new spec\n");
  });

  test("denies a Bash command that writes the spec", async () => {
    const emitted: Message[] = [];
    const { canUseTool } = createProposalController((m) => emitted.push(m), () => SPEC);
    const result = await canUseTool("Bash", { command: "sed -i 's/a/b/' docs/spec.md" });
    expect(result).toEqual({ behavior: "deny", message: BASH_DENY_MESSAGE });
    expect(emitted).toHaveLength(0);
  });

  test("allows a Bash command that only reads the spec", async () => {
    const { canUseTool } = createProposalController(() => {}, () => SPEC);
    const input = { command: "cat docs/spec.md | head -5" };
    const result = await canUseTool("Bash", input);
    expect(result).toEqual({ behavior: "allow", updatedInput: input });
  });

  test("aborting a pending proposal rejects the held call as an abort", async () => {
    const ctrl = createProposalController(() => {}, () => SPEC);
    const pending = ctrl.canUseTool("Edit", { file_path: "docs/spec.md", old_string: "line one", new_string: "ONE" });
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test("decide and abort are no-ops when nothing is waiting", () => {
    const ctrl = createProposalController(() => {}, () => SPEC);
    expect(() => ctrl.decide(true, "")).not.toThrow();
    expect(() => ctrl.abort()).not.toThrow();
  });
});

describe("targetsSpec", () => {
  test("matches the workspace-relative and an absolute spec path", () => {
    expect(targetsSpec({ file_path: "docs/spec.md" })).toBe(true);
    expect(targetsSpec({ file_path: "/home/u/ws/docs/spec.md" })).toBe(true);
  });
  test("does not match other files or a missing path", () => {
    expect(targetsSpec({ file_path: "docs/design.md" })).toBe(false);
    expect(targetsSpec({ file_path: "docs/spec.md.bak" })).toBe(false);
    expect(targetsSpec({})).toBe(false);
  });
});

describe("bashWritesSpec", () => {
  test("detects redirections and in-place editors", () => {
    expect(bashWritesSpec({ command: "echo x >> docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "cat tmp > docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "echo x | tee docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "perl -i -pe 's/a/b/' docs/spec.md" })).toBe(true);
  });
  test("leaves read-only spec commands alone and ignores other files", () => {
    expect(bashWritesSpec({ command: "grep foo docs/spec.md" })).toBe(false);
    expect(bashWritesSpec({ command: "echo x > docs/design.md" })).toBe(false);
  });
});

describe("computeAfter", () => {
  test("Edit replaces the first occurrence by default", () => {
    expect(computeAfter("Edit", "a a a", { old_string: "a", new_string: "b" })).toBe("b a a");
  });
  test("Edit with replace_all replaces every occurrence", () => {
    expect(computeAfter("Edit", "a a a", { old_string: "a", new_string: "b", replace_all: true })).toBe("b b b");
  });
  test("Edit with a missing old_string leaves the file unchanged", () => {
    expect(computeAfter("Edit", "abc", { old_string: "zzz", new_string: "b" })).toBe("abc");
  });
  test("Write returns the new content", () => {
    expect(computeAfter("Write", "old", { content: "new" })).toBe("new");
  });
});
