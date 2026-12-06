import { PROJECT_DOT_COLOR, type ProjectState } from "./statusMap";

/**
 * The small project status dot shown in the rail and on the home table
 * (prototype `.dot`, R12). Colour comes only from a token (`PROJECT_DOT_COLOR`),
 * never a literal. Because a dot is colour alone, callers that stand on their own
 * (the rail item) pass the one-line status as `label` so it is announced; the
 * home row and header, where the status also appears as text next to it, leave it
 * decorative.
 */
export function StatusDot({ state, label }: { state: ProjectState; label?: string }) {
  return (
    <span
      data-testid="status-dot"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className="inline-block size-2 flex-none rounded-full"
      style={{ background: PROJECT_DOT_COLOR[state] }}
    />
  );
}
