import { render, cleanup, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { CheckpointMarker, StatusPill } from "./StatusPill";
import {
  STATUS_LABEL,
  projectStateForSignal,
  statusKeyForProjectState,
  statusKeyForSignal,
  statusKeyForTask,
  type ProjectState,
  type StatusKey,
} from "./statusMap";
import type { LoopSignal } from "../../ipc/types/LoopSignal";
import type { TaskStatus } from "../../ipc/types/TaskStatus";

afterEach(cleanup);

// Every value the backend can emit, across the three status domains.
const TASK_STATUSES: TaskStatus[] = [
  "todo",
  "in_progress",
  "done",
  "blocked",
  "obsolete",
  "checkpoint",
  "other",
];
const LOOP_SIGNALS: LoopSignal[] = [
  "CONTINUE",
  "CHECKPOINT",
  "BLOCKED",
  "NEEDS_HUMAN",
  "DONE",
  "OTHER",
];
const PROJECT_STATES: ProjectState[] = [
  "idle",
  "progressing",
  "running",
  "waiting",
  "blocked",
  "done",
];

/** A pill must show both a glyph (SVG) and a non-empty text label. */
function expectIconAndLabel(container: HTMLElement, key: StatusKey) {
  const pill = container.querySelector(`[data-testid="status-${key}"]`);
  expect(pill, `pill for ${key}`).not.toBeNull();
  const svg = pill!.querySelector("svg");
  expect(svg, `icon for ${key}`).not.toBeNull();
  expect(svg!.innerHTML.length, `icon glyph for ${key}`).toBeGreaterThan(0);
  expect(within(pill as HTMLElement).getByText(STATUS_LABEL[key])).toBeTruthy();
}

test("every task status maps to a pill with an icon and a label", () => {
  for (const status of TASK_STATUSES) {
    const key = statusKeyForTask(status);
    const { container } = render(<StatusPill status={key} />);
    expectIconAndLabel(container, key);
    cleanup();
  }
});

test("every loop signal maps to a pill with an icon and a label", () => {
  for (const signal of LOOP_SIGNALS) {
    const key = statusKeyForSignal(signal);
    const { container } = render(<StatusPill status={key} />);
    expectIconAndLabel(container, key);
    cleanup();
  }
});

test("every project state maps to a pill with an icon and a label", () => {
  for (const state of PROJECT_STATES) {
    const key = statusKeyForProjectState(state);
    const { container } = render(<StatusPill status={key} />);
    expectIconAndLabel(container, key);
    cleanup();
  }
});

test("the checkpoint marker renders an accessible diamond icon", () => {
  const { getByRole } = render(<CheckpointMarker />);
  const icon = getByRole("img", { name: "Checkpoint" });
  expect(icon.tagName.toLowerCase()).toBe("svg");
  expect(icon.innerHTML.length).toBeGreaterThan(0);
});

test("a CONTINUE project with progress reads as in progress, not idle (S0, T024)", () => {
  // Partly done + last signal CONTINUE → "In progress", not "Not started".
  expect(projectStateForSignal("CONTINUE", { done: 7, total: 24 })).toBe("progressing");
  expect(statusKeyForProjectState(projectStateForSignal("CONTINUE", { done: 7, total: 24 }))).toBe(
    "in_progress",
  );
  // A fresh workspace (no progress) stays idle, whatever the signal.
  expect(projectStateForSignal("CONTINUE", { done: 0, total: 24 })).toBe("idle");
  expect(projectStateForSignal(null, { done: 0, total: 0 })).toBe("idle");
});

test("a custom label overrides the default (loop-signal wording)", () => {
  const { getByText } = render(
    <StatusPill status={statusKeyForSignal("CONTINUE")} label="Running · iteration 7" />,
  );
  expect(getByText("Running · iteration 7")).toBeTruthy();
});
