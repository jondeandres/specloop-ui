import type { CSSProperties } from "react";

import {
  STATUS_COLOR,
  STATUS_LABEL,
  STATUS_SVG,
  type StatusKey,
} from "./statusMap";

/**
 * The status icon (R12, ADR-009): a 16×16 glyph in the status foreground colour.
 * Colour alone is never the signal — the glyph shape distinguishes each status,
 * and `StatusPill` always pairs it with a text label. Decorative here (the pill
 * carries the accessible name); standalone users pass an `aria-label`.
 */
export function StatusIcon({
  status,
  label,
  className,
}: {
  status: StatusKey;
  /** When set, the icon is announced with this name; otherwise it is hidden. */
  label?: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={14}
      height={14}
      className={className}
      style={{ flex: "none", color: STATUS_COLOR[status].fg }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      // The glyphs are static, token-driven SVG from the design contract.
      dangerouslySetInnerHTML={{ __html: STATUS_SVG[status] }}
    />
  );
}

/** The checkpoint diamond marker, shown next to a checkpoint task's status. */
export function CheckpointMarker() {
  return (
    <StatusIcon status="checkpoint" label="Checkpoint" className="checkpoint-marker" />
  );
}

/**
 * A status pill: icon + colour + text label (never colour alone). `label`
 * overrides the default label for the status (e.g. a loop signal's own wording).
 */
export function StatusPill({
  status,
  label,
  style,
}: {
  status: StatusKey;
  label?: string;
  style?: CSSProperties;
}) {
  const text = label ?? STATUS_LABEL[status];
  const color = STATUS_COLOR[status];
  return (
    <span
      data-testid={`status-${status}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        borderRadius: "var(--r-sm)",
        padding: "2px 7px",
        fontSize: "var(--fs-xs)",
        fontWeight: "var(--fw-medium)",
        whiteSpace: "nowrap",
        background: color.bg,
        color: color.fg,
        ...style,
      }}
    >
      <StatusIcon status={status} />
      {text}
    </span>
  );
}
