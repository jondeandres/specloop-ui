// Spec-approval policy (R4, ADR-003). The agent never changes `docs/spec.md`
// without the user's approval. In a plan session `canUseTool` holds any
// `Edit`/`Write` that targets `docs/spec.md`: it reads the current file, applies
// the proposed change to compute the resulting text, emits a `spec_proposal`
// with `{before, after}`, and waits for the host's accept/reject. Accept returns
// an allow (echoing the original input, see 033) so the edit runs (the spec-edit
// skill then logs `C00N` and commits); reject returns a deny so the spec is
// left unchanged and the agent is told. A `Bash` command that writes the spec
// (e.g. `sed -i … docs/spec.md`) would bypass the diff, so it is denied outright.
// Every other tool is allowed unchanged — the question policy and the workspace's
// own settings still apply (ADR-001).
//
// Like the question controller, one controller lives per turn: a proposal is
// emitted with the turn's envelope id/session and the host decides on the same
// id. The SDK awaits each `canUseTool` before the next, so one pending decision
// at a time is enough. The file reader is injected so the policy is unit-tested
// without touching the disk.

import type { Message } from "../protocol/codec.js";
import type { CanUseToolFn, PermissionResult } from "./questions.js";

/** The spec file the policy guards, relative to the workspace `cwd`. */
export const SPEC_PATH = "docs/spec.md";

/**
 * The rejection message handed to the agent (design.md → Spec proposal, ADR-012):
 * rejecting a spec edit tells the agent to stop touching the spec and ask the user.
 * The frontend's reject call sends the same text (see src/ProjectShell.tsx and
 * tests/contract/rejectMessage.test.ts).
 */
export const REJECT_MESSAGE =
  "The user rejected this spec edit. Do not make further changes to docs/spec.md in this turn; ask the user how to proceed.";

/** The message when a `Bash` write to the spec is refused (ADR-003). */
export const BASH_DENY_MESSAGE =
  "Editing docs/spec.md through Bash is not allowed; use Edit or Write so the change can be reviewed.";

/** Reads the current contents of a workspace file (the spec); "" if absent. */
export type ReadFileFn = (relativePath: string) => string;

/** A turn's spec-proposal policy: its `canUseTool` and the host's decision seam. */
export interface ProposalController {
  /** Chain into the turn's `canUseTool`: holds spec Edit/Write, denies spec Bash. */
  canUseTool: CanUseToolFn;
  /**
   * Deliver the host's decision for the pending proposal. `accept` resolves the
   * held `canUseTool` to allow; otherwise it denies with `message`. A no-op if
   * nothing is waiting.
   */
  decide(accept: boolean, message: string): void;
  /**
   * Abort a pending proposal (the turn was cancelled): the held `canUseTool`
   * rejects so the SDK tears the turn down as an abort. A no-op if idle.
   */
  abort(): void;
}

/**
 * Build a spec-proposal controller. `emitProposal` sends a `spec_proposal`
 * protocol message to the host (the caller stamps the turn's envelope id +
 * session); `readFile` reads a workspace file relative to the turn's `cwd`.
 */
export function createProposalController(
  emitProposal: (message: Message) => void,
  readFile: ReadFileFn,
): ProposalController {
  let pending:
    | { resolve: (r: PermissionResult) => void; reject: (err: Error) => void; input: Record<string, unknown> }
    | null = null;

  const canUseTool: CanUseToolFn = async (toolName, input) => {
    if (toolName === "Bash") {
      // A shell write to the spec would bypass the diff (ADR-003): deny it.
      return bashWritesSpec(input)
        ? { behavior: "deny", message: BASH_DENY_MESSAGE }
        : { behavior: "allow", updatedInput: input };
    }
    if (toolName !== "Edit" && toolName !== "Write") return { behavior: "allow", updatedInput: input };
    if (!targetsSpec(input)) return { behavior: "allow", updatedInput: input };

    const before = readFile(SPEC_PATH);
    const after = computeAfter(toolName, before, input);
    emitProposal({ type: "spec_proposal", payload: { path: SPEC_PATH, before, after } });
    return await new Promise<PermissionResult>((resolve, reject) => {
      // Capture the held input so an accept can echo it as `updatedInput` (033):
      // the edit runs unchanged, but the CLI's updatedInput check still passes.
      pending = { resolve, reject, input };
    });
  };

  function decide(accept: boolean, message: string): void {
    const waiting = pending;
    pending = null;
    waiting?.resolve(
      accept
        ? { behavior: "allow", updatedInput: waiting.input }
        : { behavior: "deny", message: message || REJECT_MESSAGE },
    );
  }

  function abort(): void {
    const waiting = pending;
    pending = null;
    waiting?.reject(makeAbortError());
  }

  return { canUseTool, decide, abort };
}

/** Whether an `Edit`/`Write` input's `file_path` is the workspace spec. */
export function targetsSpec(input: Record<string, unknown>): boolean {
  const filePath = typeof input.file_path === "string" ? input.file_path : "";
  return normalizes(filePath, SPEC_PATH);
}

/**
 * Whether a `Bash` command writes `docs/spec.md`. A conservative check: the
 * command mentions the spec path and a redirection or an in-place editor
 * (`>`, `>>`, `tee`, `sed -i`, …). Read-only commands (`cat`, `grep`) on the
 * spec stay allowed.
 */
export function bashWritesSpec(input: Record<string, unknown>): boolean {
  const command = typeof input.command === "string" ? input.command : "";
  if (!/docs\/spec\.md/.test(command)) return false;
  return /(^|\s)(>|>>|\|\s*tee\b|tee\b)/.test(command) || /\b(sed|perl|awk)\b[^|]*\s-i\b/.test(command);
}

/** Apply the proposed `Edit`/`Write` to `before` and return the resulting text. */
export function computeAfter(toolName: string, before: string, input: Record<string, unknown>): string {
  if (toolName === "Write") {
    return typeof input.content === "string" ? input.content : "";
  }
  // Edit: substitute old_string → new_string (first occurrence, or all if replace_all).
  const oldStr = typeof input.old_string === "string" ? input.old_string : "";
  const newStr = typeof input.new_string === "string" ? input.new_string : "";
  if (oldStr.length === 0) return before;
  if (input.replace_all === true) return before.split(oldStr).join(newStr);
  const at = before.indexOf(oldStr);
  if (at === -1) return before; // the old text is gone; nothing to apply
  return before.slice(0, at) + newStr + before.slice(at + oldStr.length);
}

/**
 * Whether `filePath` points at the workspace-relative `target` (`docs/spec.md`).
 * The SDK may give an absolute path or a workspace-relative one; we match on the
 * trailing path so both forms resolve, without needing the `cwd` here.
 */
function normalizes(filePath: string, target: string): boolean {
  if (filePath.length === 0) return false;
  const norm = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm === target || norm.endsWith("/" + target);
}

/** An `AbortError` matching the SDK's, so a cancelled turn ends as an abort. */
function makeAbortError(): Error {
  const err = new Error("Operation aborted");
  err.name = "AbortError";
  return err;
}
