// Spec-hold PreToolUse hook (R4, ADR-013). Specloop workspaces allow
// `Edit(docs/**)` in `.claude/settings.json`, and the installed `claude` applies
// its allow rules BEFORE calling `canUseTool`, so an `Edit`/`Write` on
// `docs/spec.md` would run without ever reaching the spec-proposal controller and
// skip the S4 diff. A programmatic `PreToolUse` hook runs before the permission
// rules, so the hold moves here: the hook reuses the spec-proposal logic
// (compute before/after, emit `spec_proposal`, await the host's decision) and
// returns a `permissionDecision` of "allow" or "deny". A `Bash` that writes the
// spec is denied; every other tool returns no decision (`{}`) so the normal
// permission rules and `canUseTool` apply unchanged.
//
// The hook matcher is registered with `onFailure: "block"` (see plan.ts) so a
// hook that throws or times out blocks the edit rather than letting it through.
//
// Like the question/proposal controllers, one controller lives per turn: the
// callback holds at most one decision at a time (the SDK awaits each PreToolUse
// hook before the tool runs), and the host decides on the turn's envelope id.
// The file reader is injected so the hook is unit-tested without the disk.

import type { Message } from "../protocol/codec.js";
import {
  BASH_DENY_MESSAGE,
  REJECT_MESSAGE,
  SPEC_PATH,
  bashWritesSpec,
  computeAfter,
  targetsSpec,
  type ReadFileFn,
} from "./specProposal.js";

/**
 * The slice of a `PreToolUse` hook input the spec hold reads. Typed structurally
 * (not against the SDK's `PreToolUseHookInput`) so the tests need only the two
 * fields we act on and a minor SDK bump that only adds fields cannot break us.
 */
export interface PreToolUseInput {
  tool_name: string;
  tool_input: unknown;
}

/**
 * What a `PreToolUse` hook returns. `hookSpecificOutput.permissionDecision`
 * "allow"/"deny" decides the tool; an empty object `{}` means no decision, so
 * the workspace's permission rules and `canUseTool` apply as usual.
 */
export type SpecHoldOutput =
  | {
      hookSpecificOutput: {
        hookEventName: "PreToolUse";
        permissionDecision: "allow" | "deny";
        permissionDecisionReason: string;
      };
    }
  | Record<string, never>;

/** The spec-hold hook callback (one per turn) plus the host's decision seam. */
export interface SpecHoldController {
  /**
   * The `PreToolUse` hook callback. Holds a spec `Edit`/`Write`/`MultiEdit`
   * (emits a proposal, awaits the decision → allow/deny), denies a `Bash` that
   * writes the spec, and returns `{}` (no decision) for everything else.
   */
  hook(input: PreToolUseInput): Promise<SpecHoldOutput>;
  /**
   * Deliver the host's decision for the pending proposal. `accept` → allow;
   * otherwise deny with `message` (or the default reject message). A no-op if
   * nothing is waiting.
   */
  decide(accept: boolean, message: string): void;
  /**
   * Abort a pending proposal (the turn was cancelled): the held hook resolves as
   * a deny so the edit never goes through. A no-op if idle.
   */
  abort(): void;
}

/** No decision: the tool falls through to the normal permission rules. */
const NO_DECISION: SpecHoldOutput = {};

/** Build an allow/deny `PreToolUse` output with the reason the host should show. */
function decision(permissionDecision: "allow" | "deny", reason: string): SpecHoldOutput {
  return {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason },
  };
}

/**
 * Build a spec-hold hook controller. `emitProposal` sends a `spec_proposal`
 * protocol message to the host (the caller stamps the turn's envelope id +
 * session); `readFile` reads a workspace file relative to the turn's `cwd`.
 */
export function createSpecHoldController(
  emitProposal: (message: Message) => void,
  readFile: ReadFileFn,
): SpecHoldController {
  let pending: { resolve: (r: SpecHoldOutput) => void } | null = null;

  async function hook(input: PreToolUseInput): Promise<SpecHoldOutput> {
    const toolInput = isRecord(input.tool_input) ? input.tool_input : {};

    if (input.tool_name === "Bash") {
      // A shell write to the spec would bypass the diff (ADR-003/013): deny it.
      // Other Bash commands get no decision, so they run under normal rules.
      return bashWritesSpec(toolInput) ? decision("deny", BASH_DENY_MESSAGE) : NO_DECISION;
    }
    if (input.tool_name !== "Edit" && input.tool_name !== "Write" && input.tool_name !== "MultiEdit") {
      return NO_DECISION;
    }
    if (!targetsSpec(toolInput)) return NO_DECISION;

    const before = readFile(SPEC_PATH);
    const after = computeAfter(input.tool_name, before, toolInput);
    emitProposal({ type: "spec_proposal", payload: { path: SPEC_PATH, before, after } });
    return await new Promise<SpecHoldOutput>((resolve) => {
      pending = { resolve };
    });
  }

  function decide(accept: boolean, message: string): void {
    const waiting = pending;
    pending = null;
    waiting?.resolve(accept ? decision("allow", "") : decision("deny", message || REJECT_MESSAGE));
  }

  function abort(): void {
    // A cancelled turn denies the held edit so it never goes through (R4).
    const waiting = pending;
    pending = null;
    waiting?.resolve(decision("deny", REJECT_MESSAGE));
  }

  return { hook, decide, abort };
}

/** Whether a value is a plain object we can read tool-input fields off. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
