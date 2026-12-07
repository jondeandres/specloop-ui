import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MessageSquare, Pencil, Send, Trash2 } from "lucide-react";

import {
  addComment as addCommentIpc,
  deleteComment as deleteCommentIpc,
  listComments,
  updateComment as updateCommentIpc,
} from "../ipc/client";
import type { Comment } from "../ipc/types/Comment";
import DocOutline from "../outline/DocOutline";
import { useDocOutline } from "../outline/useDocOutline";
import { anchorFromSelection, resolveAnchor, type Span } from "./anchor";
import { formatCommentsMessage } from "./format";
import { decorate, docText, selectionOffsets } from "./highlight";

/**
 * The spec document with its comment margin (R3, prototype S3). Renders
 * `docs/spec.md`, lets the user select a span and attach a comment, marks every
 * commented span, shows the comments as margin cards (edit / delete), and marks
 * a comment detached when a spec change removes its quoted text.
 *
 * Anchoring works on the article's plain text (`src/comments/anchor.ts`): a
 * comment stores the quote, its heading and the offset; on every render each
 * comment is re-anchored against the current text, so an external spec edit
 * (refetched by ProjectShell on `workspace-changed`) re-marks surviving spans
 * and detaches the rest. Comments persist in SQLite (`comments.rs`), so they
 * survive an app restart.
 */
export default function SpecComments({
  project,
  specMarkdown,
  onSendToChat,
}: {
  project: string;
  specMarkdown: string;
  /** Post one chat message (the formatted comments) and switch to the Chat tab. */
  onSendToChat: (message: string) => void;
}) {
  const specRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  // The outline rail (R2): the article is both the scroll container and the
  // heading source; the rail is its sibling so anchoring text is unaffected.
  const outline = useDocOutline(articleRef, articleRef, specMarkdown);
  const [comments, setComments] = useState<Comment[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [popover, setPopover] = useState<{ x: number; y: number } | null>(null);
  // "Choose…" mode (prototype S3 tray): per-card checkboxes to send a subset.
  // null = not choosing; a Set of ids otherwise (every card starts selected).
  const [choosing, setChoosing] = useState<Set<number> | null>(null);
  // The article's current plain text, captured after render (and after the spec
  // markdown changes) so re-anchoring is derived from state — not a ref read
  // during render — and the margin's detached status stays correct.
  const [text, setText] = useState("");
  // The plain-text offsets + heading captured when the popover opened, so adding
  // a comment uses the selection even after it collapses on the button click.
  const pending = useRef<{ start: number; end: number } | null>(null);

  const reload = useCallback(() => {
    listComments(project)
      .then(setComments)
      .catch(() => setComments([]));
  }, [project]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Re-anchor every comment against the current spec text. A comment whose quote
  // is gone resolves to null — detached. Recomputed whenever the comments or the
  // spec text change.
  const resolved: ResolvedComment[] = comments.map((c) => ({
    comment: c,
    span: text
      ? resolveAnchor(text, { quote: c.quote, headingPath: c.heading_path, offset: c.offset })
      : null,
  }));

  // Capture the rendered article's plain text after markdown renders and
  // whenever the spec changes, so `resolved` (and the detached status) update.
  // `clearMarks` inside `decorate` keeps `textContent` equal to the source text,
  // so reading it after decoration is stable.
  useLayoutEffect(() => {
    const el = articleRef.current;
    if (el) setText(docText(el));
  }, [specMarkdown]);

  // Decorate the rendered article with a <mark> per attached (non-detached)
  // comment, after the markdown has rendered and whenever marks change. A layout
  // effect runs before paint so the user never sees undecorated text flash.
  useLayoutEffect(() => {
    const el = articleRef.current;
    if (!el) return;
    const spans = resolved
      .filter((r): r is ResolvedComment & { span: Span } => r.span !== null)
      .map((r) => ({ id: r.comment.id, start: r.span.start, end: r.span.end }));
    decorate(el, spans, activeId);
    // Re-decoration replaces the marks, so (re)bind their click/focus handlers.
    const marks = Array.from(el.querySelectorAll<HTMLElement>("mark[data-comment-id]"));
    const onActivate = (ev: Event) => {
      const id = Number((ev.currentTarget as HTMLElement).getAttribute("data-comment-id"));
      setActiveId(id);
    };
    for (const mark of marks) {
      mark.addEventListener("click", onActivate);
      mark.addEventListener("keydown", (ev) => {
        if ((ev as KeyboardEvent).key === "Enter" || (ev as KeyboardEvent).key === " ") {
          ev.preventDefault();
          onActivate(ev);
        }
      });
    }
    // React owns this subtree; marks are torn down and rebuilt on each run, so
    // there is nothing to clean up between runs beyond what `decorate` clears.
  });

  // Show the "Comment" popover when the user selects text inside the article.
  function onMouseUp() {
    const el = articleRef.current;
    if (!el) return;
    const offsets = selectionOffsets(el, el.ownerDocument.getSelection());
    if (!offsets) {
      setPopover(null);
      pending.current = null;
      return;
    }
    const sel = el.ownerDocument.getSelection()!;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    // The popover is positioned inside .spec, which also holds the outline rail.
    const host = (specRef.current ?? el).getBoundingClientRect();
    pending.current = offsets;
    setPopover({ x: rect.left - host.left, y: rect.top - host.top - 40 });
  }

  async function addComment() {
    const el = articleRef.current;
    const offsets = pending.current;
    if (!el || !offsets) return;
    const anchor = anchorFromSelection(docText(el), offsets.start, offsets.end);
    setPopover(null);
    pending.current = null;
    if (!anchor) return;
    const created = await addCommentIpc(
      project,
      anchor.quote,
      anchor.headingPath,
      anchor.offset,
      "",
    );
    el.ownerDocument.getSelection()?.removeAllRanges();
    await new Promise((r) => setTimeout(r, 0));
    reload();
    setActiveId(created.id);
    setEditing(created.id); // open the new card straight into edit mode
  }

  async function saveBody(id: number, body: string) {
    await updateCommentIpc(id, body);
    setEditing(null);
    reload();
  }

  async function remove(id: number) {
    await deleteCommentIpc(id);
    if (activeId === id) setActiveId(null);
    if (editing === id) setEditing(null);
    reload();
  }

  // Send comments to the Plan chat as one message (R3). `ids` null = send all
  // open comments; otherwise the chosen subset, in the margin's display order.
  function send(ids: Set<number> | null) {
    const chosen = ordered
      .map((r) => r.comment)
      .filter((c) => ids === null || ids.has(c.id));
    if (chosen.length === 0) return;
    onSendToChat(formatCommentsMessage(chosen));
    setChoosing(null);
  }

  function toggleChosen(id: number) {
    setChoosing((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Detached comments float to the top of the margin (prototype S3); the rest
  // keep their stored (creation) order.
  const ordered = [...resolved].sort((a, b) => {
    const ad = a.span === null ? 0 : 1;
    const bd = b.span === null ? 0 : 1;
    if (ad !== bd) return ad - bd; // detached (0) first
    return a.comment.id - b.comment.id;
  });

  return (
    <div ref={specRef} className={outline.tree.length > 0 ? "spec has-outline" : "spec"}>
      <DocOutline
        tree={outline.tree}
        activeKey={outline.activeKey}
        collapsed={outline.collapsed}
        onToggle={outline.toggle}
        onSelect={outline.scrollTo}
      />
      <article
        ref={articleRef}
        className="doc"
        data-testid="spec-view"
        // Focusable so keyboard users can scroll the document (axe
        // scrollable-region-focusable) after jumping to a section from the rail.
        tabIndex={0}
        onMouseUp={onMouseUp}
      >
        <Markdown remarkPlugins={[remarkGfm]}>{specMarkdown}</Markdown>
      </article>

      {popover ? (
        <span
          className="pop"
          data-pos=""
          data-testid="selection-popover"
          style={{ left: popover.x, top: popover.y }}
        >
          <button type="button" className="btn btn-pri" data-testid="add-comment" onClick={addComment}>
            <MessageSquare size={14} aria-hidden="true" />
            Comment
          </button>
        </span>
      ) : null}

      <aside className="margin" data-testid="comment-margin" aria-label="comments">
        {ordered.map(({ comment, span }) => (
          <CommentCard
            key={comment.id}
            comment={comment}
            detached={span === null}
            active={comment.id === activeId}
            editing={editing === comment.id}
            chosen={choosing === null ? null : choosing.has(comment.id)}
            onToggleChosen={() => toggleChosen(comment.id)}
            onFocus={() => setActiveId(comment.id)}
            onEdit={() => {
              setActiveId(comment.id);
              setEditing(comment.id);
            }}
            onSave={(body) => saveBody(comment.id, body)}
            onDelete={() => remove(comment.id)}
          />
        ))}
      </aside>

      {comments.length > 0 ? (
        <div className="tray" data-testid="send-comments">
          {choosing === null ? (
            <>
              <span className="tray-count">
                {comments.length} open {comments.length === 1 ? "comment" : "comments"}
              </span>
              <p>Send comments to the agent with their quoted text and section.</p>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="send-choose"
                onClick={() => setChoosing(new Set(comments.map((c) => c.id)))}
              >
                Choose…
              </button>
              <button
                type="button"
                className="btn btn-pri"
                data-testid="send-all"
                onClick={() => send(null)}
              >
                <Send size={14} aria-hidden="true" />
                Send all to chat
              </button>
            </>
          ) : (
            <>
              <span className="tray-count">{choosing.size} selected</span>
              <p>Tick the comments to send, then Send selected.</p>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="send-cancel"
                onClick={() => setChoosing(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-pri"
                data-testid="send-selected"
                disabled={choosing.size === 0}
                onClick={() => send(choosing)}
              >
                <Send size={14} aria-hidden="true" />
                Send selected
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

interface ResolvedComment {
  comment: Comment;
  span: Span | null;
}

function CommentCard({
  comment,
  detached,
  active,
  editing,
  chosen,
  onToggleChosen,
  onFocus,
  onEdit,
  onSave,
  onDelete,
}: {
  comment: Comment;
  detached: boolean;
  active: boolean;
  editing: boolean;
  /** null = not in "Choose…" mode; true/false = ticked for a subset send. */
  chosen: boolean | null;
  onToggleChosen: () => void;
  onFocus: () => void;
  onEdit: () => void;
  onSave: (body: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(comment.body);
  useEffect(() => {
    if (editing) setDraft(comment.body);
  }, [editing, comment.body]);

  return (
    <div
      className={["cm", active ? "on" : "", detached ? "det" : ""].join(" ").trim()}
      data-testid="spec-comment"
      data-comment-id={comment.id}
      data-detached={detached ? "true" : "false"}
      onClick={onFocus}
    >
      {chosen !== null ? (
        <label className="cm-pick" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            data-testid="comment-pick"
            checked={chosen}
            onChange={onToggleChosen}
          />
          Send this comment
        </label>
      ) : null}
      <q>{comment.quote}</q>
      {detached ? (
        <div className="pill b-waiting det-pill" data-testid="detached-pill">
          Detached: text no longer in spec
        </div>
      ) : null}

      {editing ? (
        <div>
          <textarea
            className="input"
            data-testid="comment-input"
            aria-label="Comment text"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
          />
          <div className="ft">
            <span className="sp" />
            <button
              type="button"
              className="btn btn-pri"
              data-testid="comment-save"
              onClick={(e) => {
                e.stopPropagation();
                onSave(draft);
              }}
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <>
          <div data-testid="comment-body">{comment.body}</div>
          <div className="ft">
            <span>{comment.heading_path || "spec"}</span>
            <span className="sp" />
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="Edit comment"
              data-testid="comment-edit"
              onClick={(e) => {
                e.stopPropagation();
                onEdit();
              }}
            >
              <Pencil size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="Delete comment"
              data-testid="comment-delete"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
