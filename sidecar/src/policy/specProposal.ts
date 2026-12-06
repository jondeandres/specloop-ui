// Spec-approval logic (R4, ADR-003/013). The agent never changes `docs/spec.md`
// without the user's approval. The hold itself is a `PreToolUse` hook (see
// specHold.ts) so the workspace's `Edit(docs/**)` allow cannot bypass it; this
// module holds the shared, pure pieces that hook reuses: which tool inputs touch
// the spec, whether a `Bash` command writes it, how to compute the proposed
// `after` text for the diff, and the two messages the host sends back (the reject
// message and the Bash-is-not-allowed message).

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

/** Whether an `Edit`/`Write`/`MultiEdit` input's `file_path` is the workspace spec. */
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

/** Apply the proposed `Edit`/`Write`/`MultiEdit` to `before`, returning the result. */
export function computeAfter(toolName: string, before: string, input: Record<string, unknown>): string {
  if (toolName === "Write") {
    return typeof input.content === "string" ? input.content : "";
  }
  if (toolName === "MultiEdit") {
    // Apply each `{ old_string, new_string, replace_all? }` in order (the edits
    // chain: each sees the previous one's result), like the tool itself.
    const edits = Array.isArray(input.edits) ? input.edits : [];
    return edits.reduce<string>((text, raw) => applyEdit(text, (raw ?? {}) as Record<string, unknown>), before);
  }
  // Edit: one substitution.
  return applyEdit(before, input);
}

/** Substitute `old_string` → `new_string` in `text` (first occurrence, or all if replace_all). */
function applyEdit(text: string, input: Record<string, unknown>): string {
  const oldStr = typeof input.old_string === "string" ? input.old_string : "";
  const newStr = typeof input.new_string === "string" ? input.new_string : "";
  if (oldStr.length === 0) return text;
  if (input.replace_all === true) return text.split(oldStr).join(newStr);
  const at = text.indexOf(oldStr);
  if (at === -1) return text; // the old text is gone; nothing to apply
  return text.slice(0, at) + newStr + text.slice(at + oldStr.length);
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
