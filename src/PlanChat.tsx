import { useEffect, useRef, useState } from "react";

import { onPlanChat, readPlanChat, sendPlanChat, cancelPlanChat } from "./ipc/client";
import type { ChatMessage } from "./ipc/types/ChatMessage";

/**
 * Plan chat (R2, prototype S2). The user converses with the agent to create and
 * iterate on the spec. Messages stream in as they arrive; while a turn is
 * running the input is disabled and shows a busy state with elapsed time and a
 * Cancel (Esc) button. The conversation is reloaded from the backend on open, so
 * it — and the agent's context (via the stored session id) — survives switching
 * sections/projects and an app restart.
 *
 * Only user and assistant messages are shown (the `chat_delta` stream); tool use
 * is not surfaced. The streaming reply ends with a caret until the turn finishes.
 */
export default function PlanChat({ project }: { project: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // The assistant text streaming in for the current turn (null = no turn running).
  const [streaming, setStreaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const streamingRef = useRef("");
  const msgsEndRef = useRef<HTMLDivElement | null>(null);

  // Load the stored conversation on open / project change (R2: survives restart).
  useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setStreaming(null);
    setBusy(false);
    setError(null);
    readPlanChat(project)
      .then((log) => {
        if (!cancelled) setMessages(log);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  // Subscribe to this project's stream: deltas append to the streaming reply;
  // done commits it as an assistant message; error ends the turn with a message.
  useEffect(() => {
    const unlisten = onPlanChat(project, {
      onDelta: (text) => {
        streamingRef.current += text;
        setStreaming(streamingRef.current);
      },
      onDone: () => {
        const text = streamingRef.current;
        streamingRef.current = "";
        setStreaming(null);
        setBusy(false);
        if (text.length > 0) {
          setMessages((prev) => [...prev, { role: "assistant", text, at: "" }]);
        }
      },
      onError: (message) => {
        streamingRef.current = "";
        setStreaming(null);
        setBusy(false);
        setError(message);
      },
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
  }, [project]);

  // Elapsed-time ticker while a turn runs.
  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // Keep the newest message in view as the conversation grows / streams.
  useEffect(() => {
    msgsEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming]);

  function send() {
    const text = draft.trim();
    if (text.length === 0 || busy) return;
    setError(null);
    setDraft("");
    streamingRef.current = "";
    setStreaming("");
    setBusy(true);
    sendPlanChat(project, text)
      .then((userMessage) => {
        setMessages((prev) => [...prev, userMessage]);
      })
      .catch((e) => {
        // The turn never started (e.g. node/claude unresolved): surface it.
        setStreaming(null);
        setBusy(false);
        setError(String(e));
      });
  }

  function cancel() {
    cancelPlanChat(project).catch(() => {});
    streamingRef.current = "";
    setStreaming(null);
    setBusy(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter is a newline (prototype S2 composer).
    if (e.key === "Enter" && !e.shiftKey && !busy) {
      e.preventDefault();
      send();
    }
  }

  // Esc cancels the running turn (prototype S2: "Cancel (Esc)").
  useEffect(() => {
    if (!busy) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    }
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const empty = messages.length === 0 && streaming === null && !busy;

  return (
    <div data-testid="plan-chat" className="grid h-full grid-rows-[minmax(0,1fr)_auto]">
      {empty ? (
        <EmptyState />
      ) : (
        <div className="overflow-auto py-5">
          <div className="mx-auto max-w-[760px] px-6">
            {messages.map((m, i) => (
              <ChatBubble key={i} role={m.role} text={m.text} />
            ))}
            {streaming !== null ? <ChatBubble role="assistant" text={streaming} streaming /> : null}
            {error ? (
              <p role="alert" className="my-3 text-sm text-st-blocked">
                {error}
              </p>
            ) : null}
            <div ref={msgsEndRef} />
          </div>
        </div>
      )}

      <div className="border-t border-border bg-bg py-3">
        <div className="mx-auto max-w-[760px] px-6">
          <div className="grid gap-2 rounded-lg border border-border-strong p-2.5">
            <textarea
              aria-label="Message"
              className="min-h-[40px] resize-none border-0 bg-transparent text-md outline-none"
              placeholder={
                busy ? "Specloop is working… you can type your next message" : "Describe what you want to build…"
              }
              value={draft}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <div className="flex items-center justify-between">
              {busy ? (
                <span className="flex items-center gap-2 text-sm text-text-2">
                  <span className="spinner" aria-hidden="true" />
                  Agent is working · {elapsed}s
                </span>
              ) : (
                <small className="text-text-3">↵ to send · ⇧↵ new line</small>
              )}
              {busy ? (
                <button type="button" className="btn" data-testid="chat-cancel" onClick={cancel}>
                  Cancel <kbd>Esc</kbd>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-pri"
                  data-testid="chat-send"
                  disabled={draft.trim().length === 0}
                  onClick={send}
                >
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One message bubble. The assistant's streaming turn ends with a blinking caret. */
function ChatBubble({ role, text, streaming }: { role: ChatMessage["role"]; text: string; streaming?: boolean }) {
  const isAgent = role === "assistant";
  return (
    <div className="mb-[18px] grid grid-cols-[28px_minmax(0,1fr)] gap-2.5" data-testid={`chat-${role}`}>
      <span
        className={[
          "grid h-7 w-7 place-items-center rounded-full text-xs font-semibold",
          isAgent ? "bg-accent text-accent-fg" : "bg-bg-muted text-text",
        ].join(" ")}
        aria-hidden="true"
      >
        {isAgent ? "S" : "JD"}
      </span>
      <div>
        <div className="text-sm font-semibold">{isAgent ? "Specloop" : "You"}</div>
        <p className="my-1 whitespace-pre-wrap text-md">
          {text}
          {streaming ? <span className="caret" aria-hidden="true" /> : null}
        </p>
      </div>
    </div>
  );
}

/** S2 empty: an inviting first prompt for a project with no conversation yet. */
function EmptyState() {
  return (
    <div className="grid place-items-center p-10 text-center" data-testid="plan-chat-empty">
      <div className="max-w-[520px]">
        <h3 className="text-lg font-semibold">Start with the spec</h3>
        <p className="mt-1 text-text-2">
          Describe what you want to build. The agent writes <code>docs/spec.md</code> with you, one requirement at a
          time.
        </p>
      </div>
    </div>
  );
}
