import type { Comment } from "../ipc/types/Comment";

/**
 * Format open spec comments into one chat message for the agent (R3, prototype
 * S3 tray). The message lists, per comment, the quoted span, the section
 * (heading) it sits under and the comment text — so the agent knows exactly what
 * each note refers to (see docs/design.md "Comments → agent"). Pure: the tray
 * calls this and posts the result as a single `send_plan_chat` turn.
 */
export function formatCommentsMessage(comments: Comment[]): string {
  const blocks = comments.map((c, i) => {
    const section = c.heading_path.trim() || "spec";
    const body = c.body.trim() || "(no comment text)";
    return [
      `${i + 1}. Section: ${section}`,
      `   Quote: "${c.quote}"`,
      `   Comment: ${body}`,
    ].join("\n");
  });
  const header =
    comments.length === 1
      ? "I have a comment on the spec:"
      : `I have ${comments.length} comments on the spec:`;
  return [header, "", ...blocks].join("\n");
}
