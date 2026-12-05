import { FileText, MessageSquare } from "lucide-react";

import SpecComments from "./comments/SpecComments";

/**
 * Spec viewer (R3, prototype S3). Renders `docs/spec.md` as formatted markdown
 * (GFM: tables, headings, lists, code) in a reading column (~68ch) beside a
 * 300px comment margin. When the spec is missing it shows the S3 empty state
 * inviting the user to start in the chat; otherwise it delegates to
 * `SpecComments`, which adds the text-selection comments (task 019).
 *
 * The markdown comes from the workspace read in ProjectShell, which refetches on
 * `workspace-changed`, so an external edit to docs/spec.md re-renders the view
 * and re-anchors (or detaches) the comments.
 */
export default function SpecViewer({
  project,
  specMarkdown,
  onGoToChat,
  onSendToChat,
}: {
  project: string;
  specMarkdown: string | null;
  onGoToChat: () => void;
  /** Post the formatted comments as one chat message and switch to Chat (R3). */
  onSendToChat: (message: string) => void;
}) {
  if (!specMarkdown) {
    return (
      <div className="empty" data-testid="spec-empty">
        <div>
          <div className="ico">
            <FileText size={22} aria-hidden="true" />
          </div>
          <h3>No spec yet</h3>
          <p>
            <code>docs/spec.md</code> doesn't exist. Start in the chat and the agent will write it
            with you.
          </p>
          <button type="button" className="btn btn-pri" onClick={onGoToChat}>
            <MessageSquare size={14} aria-hidden="true" />
            Go to chat
          </button>
        </div>
      </div>
    );
  }

  return (
    <SpecComments project={project} specMarkdown={specMarkdown} onSendToChat={onSendToChat} />
  );
}
