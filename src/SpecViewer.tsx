import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileText, MessageSquare } from "lucide-react";

/**
 * Spec viewer (R3, prototype S3). Renders `docs/spec.md` as formatted markdown
 * (GFM: tables, headings, lists, code) in a reading column (~68ch) beside a
 * 300px margin that will hold comments (task 019). When the spec is missing it
 * shows the S3 empty state inviting the user to start in the chat.
 *
 * The markdown comes from the workspace read in ProjectShell, which refetches on
 * `workspace-changed`, so an external edit to docs/spec.md re-renders the view.
 */
export default function SpecViewer({
  specMarkdown,
  onGoToChat,
}: {
  specMarkdown: string | null;
  onGoToChat: () => void;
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
    <div className="spec">
      <article className="doc" data-testid="spec-view">
        <Markdown remarkPlugins={[remarkGfm]}>{specMarkdown}</Markdown>
      </article>
      {/* The 300px comment margin (S3). Empty until task 019 wires comments. */}
      <aside className="margin" data-testid="comment-margin" aria-label="comments" />
    </div>
  );
}
