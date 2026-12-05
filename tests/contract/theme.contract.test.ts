// Fake-backend theme contract (task 012, ADR-009).
//
// The e2e theme spec drives the UI against these same `handleCommand` responses;
// this unit-level test pins the behaviour so a regression shows up without a
// browser. It mirrors the Rust `theme::Theme` + `get_theme`/`set_theme`
// (src-tauri/src/theme.rs, lib.rs): an unset preference resolves to "system",
// and set/get round-trips the chosen value.

import { afterEach, expect, test } from "vitest";

import { handleCommand, resetFakeBackend } from "../e2e/fake-backend";
import type { Theme } from "../../src/ipc/types/Theme";

afterEach(() => resetFakeBackend());

function get(): Theme {
  return handleCommand("get_theme") as Theme;
}

function set(theme: Theme): Theme {
  return handleCommand("set_theme", { theme }) as Theme;
}

test("an unset preference defaults to system", () => {
  expect(get()).toBe("system");
});

test("set_theme persists and echoes each choice", () => {
  for (const theme of ["light", "dark", "system"] as const) {
    expect(set(theme)).toBe(theme);
    expect(get()).toBe(theme);
  }
});

test("an unknown theme value falls back to system", () => {
  expect(handleCommand("set_theme", { theme: "sepia" })).toBe("system");
  expect(get()).toBe("system");
});
