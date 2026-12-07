import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DocOutline from "./DocOutline";
import { buildTree } from "./model";

afterEach(cleanup);

const tree = buildTree([
  { level: 1, text: "Spec" },
  { level: 2, text: "Overview" },
  { level: 2, text: "Requirements" },
  { level: 3, text: "R1 — Outline" },
  { level: 3, text: "R2 — Spec view" },
]);
const [spec] = tree;
const [overview, requirements] = spec.children;
const [r1] = requirements.children;

function renderOutline(props: Partial<Parameters<typeof DocOutline>[0]> = {}) {
  const onToggle = vi.fn();
  const onSelect = vi.fn();
  render(
    <DocOutline
      tree={tree}
      activeKey={overview.key}
      collapsed={new Set()}
      onToggle={onToggle}
      onSelect={onSelect}
      {...props}
    />,
  );
  return { onToggle, onSelect };
}

describe("DocOutline", () => {
  it("renders nothing for an empty tree", () => {
    const { container } = render(
      <DocOutline tree={[]} activeKey={null} collapsed={new Set()} onToggle={() => {}} onSelect={() => {}} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("is a navigation landmark named Outline listing every entry in order", () => {
    renderOutline();
    const nav = screen.getByRole("navigation", { name: "Outline" });
    const entries = within(nav).getAllByTestId("outline-entry").map((b) => b.textContent);
    expect(entries).toEqual(["Spec", "Overview", "Requirements", "R1 — Outline", "R2 — Spec view"]);
    const levels = within(nav)
      .getAllByTestId("outline-item")
      .map((li) => li.getAttribute("data-level"));
    expect(levels).toEqual(["1", "2", "2", "3", "3"]);
  });

  it("marks exactly the active entry with aria-current", () => {
    renderOutline({ activeKey: r1.key });
    const current = screen.getAllByTestId("outline-entry").filter((b) => b.hasAttribute("aria-current"));
    expect(current.map((b) => b.textContent)).toEqual(["R1 — Outline"]);
    expect(current[0].getAttribute("aria-current")).toBe("location");
  });

  it("entries and toggles are native buttons (Tab + Enter/Space)", () => {
    renderOutline();
    for (const el of [...screen.getAllByTestId("outline-entry"), ...screen.getAllByTestId("outline-toggle")]) {
      expect(el.tagName).toBe("BUTTON");
      expect(el.getAttribute("type")).toBe("button");
    }
  });

  it("shows a toggle only on entries with children, all expanded at first", () => {
    renderOutline();
    const toggles = screen.getAllByTestId("outline-toggle");
    expect(toggles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Sub-sections of Spec",
      "Sub-sections of Requirements",
    ]);
    expect(toggles.every((t) => t.getAttribute("aria-expanded") === "true")).toBe(true);
  });

  it("hides the descendants of a collapsed entry", () => {
    renderOutline({ collapsed: new Set([requirements.key]) });
    const entries = screen.getAllByTestId("outline-entry").map((b) => b.textContent);
    expect(entries).toEqual(["Spec", "Overview", "Requirements"]);
    const toggle = screen.getByRole("button", { name: "Sub-sections of Requirements" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("calls onSelect / onToggle with the entry key", () => {
    const { onSelect, onToggle } = renderOutline();
    fireEvent.click(screen.getByRole("button", { name: "R1 — Outline" }));
    expect(onSelect).toHaveBeenCalledWith(r1.key);
    fireEvent.click(screen.getByRole("button", { name: "Sub-sections of Spec" }));
    expect(onToggle).toHaveBeenCalledWith(spec.key);
  });
});
