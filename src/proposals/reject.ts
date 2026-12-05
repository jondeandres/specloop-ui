// The reason the frontend hands the agent when the user rejects a proposed spec
// edit (R4, ADR-012). It must stay identical to the sidecar's REJECT_MESSAGE
// (sidecar/src/policy/specProposal.ts) — enforced by
// tests/contract/rejectMessage.test.ts. Kept in its own React-free module so the
// contract test can import it without pulling in ProjectShell's component tree.
export const PROPOSAL_REJECT_MESSAGE =
  "The user rejected this spec edit. Do not make further changes to docs/spec.md in this turn; ask the user how to proceed.";
