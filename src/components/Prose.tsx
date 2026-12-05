import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Rendered markdown, using the same renderer as the spec viewer (react-markdown
 * + remark-gfm) so chat messages (S2) and task description / acceptance criteria
 * (S6) show inline code, emphasis and lists instead of raw markup. The `.doc`
 * class carries the shared, token-driven typography (app.css); `compact` trims
 * the first/last block margins for inline use inside a bubble or a field.
 */
export default function Prose({
  children,
  className,
  compact = false,
  "data-testid": testId,
}: {
  children: string;
  className?: string;
  compact?: boolean;
  "data-testid"?: string;
}) {
  return (
    <div
      className={["doc doc-inline", compact ? "doc-compact" : "", className ?? ""].join(" ").trim()}
      data-testid={testId}
    >
      <Markdown remarkPlugins={[remarkGfm]}>{children}</Markdown>
    </div>
  );
}
