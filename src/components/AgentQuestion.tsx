import { useEffect, useRef, useState } from "react";

import type { QuestionItem } from "../ipc/client";
import { StatusIcon } from "./status/StatusPill";

/**
 * The shared agent-question card (R2 + R9, prototype S2 question). The agent
 * called `AskUserQuestion`; this renders each question with its options as
 * radios (or checkboxes for multi-select), each with its description, plus an
 * "Other" free-text answer, and sends the chosen answers back. Used in the Plan
 * chat now and reused in the Implementation feed (task 024), so it takes just
 * the questions and an `onAnswer` callback and keeps no transport knowledge.
 *
 * Keyboard (S2): number keys 1–n select an option in the focused question; ⌘↵
 * sends. An answered card is rendered read-only by the caller (it stays in the
 * transcript), so this component is only mounted while a question is pending.
 */
export default function AgentQuestion({
  questions,
  onAnswer,
}: {
  questions: QuestionItem[];
  /** Called with the answers keyed by question text when the user sends. */
  onAnswer: (answers: Record<string, string>) => void;
}) {
  // Per-question selection: the set of chosen option indices, and the "Other"
  // text (a non-empty "Other" counts as the choice for that question).
  const [chosen, setChosen] = useState<number[][]>(() => questions.map(() => []));
  const [other, setOther] = useState<string[]>(() => questions.map(() => ""));
  // The question the keyboard shortcuts act on (the last one the user touched).
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);

  function toggle(qi: number, oi: number) {
    setActive(qi);
    setChosen((prev) =>
      prev.map((sel, i) => {
        if (i !== qi) return sel;
        if (questions[i].multi_select) {
          return sel.includes(oi) ? sel.filter((x) => x !== oi) : [...sel, oi];
        }
        // Single-select: replace the choice (and clear Other for this question).
        return [oi];
      }),
    );
    if (!questions[qi].multi_select) setOther((prev) => prev.map((t, i) => (i === qi ? "" : t)));
  }

  function setOtherText(qi: number, text: string) {
    setActive(qi);
    setOther((prev) => prev.map((t, i) => (i === qi ? text : t)));
    // Typing an Other answer clears single-select options (it is the choice now).
    if (!questions[qi].multi_select && text.length > 0) {
      setChosen((prev) => prev.map((sel, i) => (i === qi ? [] : sel)));
    }
  }

  /** The answer string for one question: chosen labels + Other, joined by ", ". */
  function answerFor(qi: number): string {
    const labels = chosen[qi].map((oi) => questions[qi].options[oi]?.label).filter(Boolean) as string[];
    const extra = other[qi].trim();
    if (extra.length > 0) labels.push(extra);
    return labels.join(", ");
  }

  // Ready to send once every question has an answer (an option or Other text).
  const complete = questions.every((_, qi) => answerFor(qi).length > 0);

  function send() {
    if (!complete) return;
    const answers: Record<string, string> = {};
    questions.forEach((q, qi) => {
      answers[q.question] = answerFor(qi);
    });
    onAnswer(answers);
  }

  // Number keys 1–n select an option in the active question; ⌘↵ sends.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        send();
        return;
      }
      // Don't hijack digits typed into the "Other" free-text field.
      if (document.activeElement instanceof HTMLInputElement && document.activeElement.type === "text") return;
      const n = Number(e.key);
      const opts = questions[active]?.options.length ?? 0;
      if (Number.isInteger(n) && n >= 1 && n <= opts) {
        e.preventDefault();
        toggle(active, n - 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, chosen, other, questions]);

  const multiHint = questions.some((q) => q.multi_select);
  const maxOpts = Math.max(...questions.map((q) => q.options.length + 1));

  return (
    <div
      ref={rootRef}
      data-testid="agent-question"
      className="overflow-hidden rounded-lg border border-st-waiting bg-bg shadow-sm"
    >
      {questions.map((q, qi) => (
        <div key={qi}>
          <div className="flex items-center gap-2 bg-st-waiting-bg px-3 py-2 text-xs font-medium text-st-waiting">
            <StatusIcon status="waiting" />
            {q.header}
          </div>
          <div className="p-3">
            <p className="mb-2.5 text-md font-medium">{q.question}</p>
            {q.options.map((opt, oi) => {
              const selected = chosen[qi].includes(oi);
              return (
                <label
                  key={oi}
                  data-testid="question-option"
                  className={[
                    "mb-1.5 flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5",
                    selected ? "border-accent bg-accent-subtle" : "border-border hover:bg-bg-subtle",
                  ].join(" ")}
                >
                  <input
                    type={q.multi_select ? "checkbox" : "radio"}
                    name={`q-${qi}`}
                    className="mt-0.5 accent-accent"
                    checked={selected}
                    onChange={() => toggle(qi, oi)}
                  />
                  <span className="flex-1">
                    <b className="font-medium">{opt.label}</b>
                    {opt.description ? <small className="block text-text-3">{opt.description}</small> : null}
                  </span>
                  <kbd className="ml-auto text-text-3">{oi + 1}</kbd>
                </label>
              );
            })}
            {/* "Other": a free-text answer the SDK provides automatically. */}
            <label
              className={[
                "mb-1.5 flex cursor-text items-start gap-2.5 rounded-md border p-2.5",
                other[qi].trim().length > 0 ? "border-accent bg-accent-subtle" : "border-border hover:bg-bg-subtle",
              ].join(" ")}
            >
              <input
                type={q.multi_select ? "checkbox" : "radio"}
                name={`q-${qi}`}
                className="mt-0.5 accent-accent"
                checked={other[qi].trim().length > 0}
                readOnly
                tabIndex={-1}
              />
              <span className="flex-1">
                <b className="font-medium">Other</b>
                <input
                  type="text"
                  aria-label={`Other answer for ${q.header}`}
                  data-testid="question-other"
                  className="input mt-1.5"
                  placeholder="Type your own answer…"
                  value={other[qi]}
                  onFocus={() => setActive(qi)}
                  onChange={(e) => setOtherText(qi, e.target.value)}
                />
              </span>
            </label>
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between gap-2 px-3 pb-3">
        <small className="text-text-3">
          {multiHint ? "Select all that apply · " : ""}Answer with 1–{maxOpts}, then ⌘↵
        </small>
        <button type="button" className="btn btn-pri" data-testid="question-send" disabled={!complete} onClick={send}>
          Send answer
        </button>
      </div>
    </div>
  );
}
