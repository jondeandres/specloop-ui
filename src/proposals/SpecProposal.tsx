import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";

import type { Comment } from "../ipc/types/Comment";
import { StatusPill } from "../components/status/StatusPill";
import { computeDiff } from "./diff";

/**
 * The proposed-spec-edit view (R4, prototype S4). When the agent calls
 * `Edit`/`Write` on `docs/spec.md`, the sidecar holds the call and the backend
 * emits the before/after text; this replaces the spec view until the user
 * decides. It shows the file name, the `+N −M` line counts computed from the
 * diff, Reject / Accept, and the unified diff with line numbers and `+`/`−`
 * signs (never colour alone). No title or change id is shown — the agent assigns
 * `C00N` only after accept.
 *
 * Comments can be marked resolved on accept: each open comment gets a checkbox
 * (all ticked by default); the ticked ids are passed to `onAccept` so the shell
 * resolves them once the edit is allowed.
 */
export default function SpecProposal({
  path,
  before,
  after,
  comments,
  onAccept,
  onReject,
}: {
  path: string;
  before: string;
  after: string;
  /** Open comments offered for "mark resolved on accept". */
  comments: Comment[];
  /** Accept: allow the edit, then resolve the ticked comment ids. */
  onAccept: (resolveIds: number[]) => void;
  /** Reject: deny the edit; the spec is left unchanged. */
  onReject: () => void;
}) {
  const diff = computeDiff(before, after);
  // Every open comment starts ticked (prototype S4: checked by default). The
  // comments load asynchronously after the proposal arrives, so re-seed the set
  // whenever the set of comment ids changes (not on every keystroke elsewhere).
  const [resolve, setResolve] = useState<Set<number>>(() => new Set(comments.map((c) => c.id)));
  const commentIds = comments.map((c) => c.id).join(",");
  useEffect(() => {
    setResolve(new Set(comments.map((c) => c.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentIds]);

  function toggle(id: number) {
    setResolve((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="overflow-auto pb-5" data-testid="spec-proposal">
      <div className="flex items-start gap-3 px-6 pb-3 pt-4">
        <div className="flex-1">
          <div className="mb-1 flex items-center gap-2">
            <StatusPill status="waiting" label="Needs your review" />
            <span className="text-xs text-text-3">Proposed by the agent</span>
          </div>
          <h3 className="text-lg font-semibold">
            Proposed edit to <span className="font-mono">{path}</span>
          </h3>
          <p className="mt-1 text-text-2" data-testid="proposal-counts">
            +{diff.added} −{diff.removed} lines. On accept the agent logs the change and commits it.
          </p>
        </div>
        <button type="button" className="btn" data-testid="proposal-reject" onClick={onReject}>
          <X size={14} aria-hidden="true" />
          Reject
        </button>
        <button
          type="button"
          className="btn btn-pri"
          data-testid="proposal-accept"
          onClick={() => onAccept([...resolve])}
        >
          <Check size={14} aria-hidden="true" />
          Accept
        </button>
      </div>

      <div
        className="mx-6 mb-4 overflow-hidden rounded-lg border border-border font-mono text-[12.5px] leading-relaxed"
        data-testid="proposal-diff"
      >
        <div className="border-b border-border bg-bg-subtle px-2.5 py-1.5 font-sans text-xs text-text-2">
          {path}
        </div>
        {diff.lines.map((line, i) => (
          <div
            key={i}
            className={[
              "grid grid-cols-[44px_18px_minmax(0,1fr)] whitespace-pre-wrap",
              line.kind === "add" ? "bg-diff-add-bg" : "",
              line.kind === "del" ? "bg-diff-del-bg" : "",
              line.kind === "hunk" ? "bg-accent-subtle text-text-2" : "",
            ].join(" ")}
            data-kind={line.kind}
          >
            <span className="select-none pr-2 text-right text-text-3">{line.ln ?? ""}</span>
            <span
              className={[
                line.kind === "add" ? "text-diff-add" : "",
                line.kind === "del" ? "text-diff-del" : "",
              ].join(" ")}
            >
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
            </span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>

      {comments.length > 0 ? (
        <div className="px-6" data-testid="proposal-resolve">
          <h5 className="mb-1.5 text-xs font-medium text-text-3">Comments you sent in this chat</h5>
          {comments.map((c) => (
            <label key={c.id} className="mb-1 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                data-testid="resolve-pick"
                checked={resolve.has(c.id)}
                onChange={() => toggle(c.id)}
              />
              Mark resolved on accept: <i>“{truncate(c.quote)}”</i>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Keep the quoted text to a short preview in the resolve list. */
function truncate(text: string, max = 48): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
