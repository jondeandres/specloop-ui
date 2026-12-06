import { render, screen, cleanup, act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ThemeProvider, useTheme } from "./ThemeProvider";
import type { Theme } from "../ipc/types/Theme";

// The provider talks to the backend through the IPC client; mock it so the test
// is a pure unit over the resolution + data-theme logic.
const stored = { theme: "system" as Theme };
vi.mock("../ipc/client", () => ({
  getTheme: () => Promise.resolve(stored.theme),
  setTheme: (t: Theme) => {
    stored.theme = t;
    return Promise.resolve(t);
  },
}));

// A controllable matchMedia so the test can flip the OS colour scheme.
let osDark = false;
const listeners = new Set<() => void>();
function installMatchMedia() {
  window.matchMedia = ((query: string) => ({
    // A getter so a captured MediaQueryList reflects later OS changes, as a real
    // one does (the provider reads `mql.matches` inside its change handler).
    get matches() {
      return query.includes("dark") ? osDark : !osDark;
    },
    media: query,
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    // Legacy no-ops some libs still probe.
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
function setOsDark(dark: boolean) {
  osDark = dark;
  act(() => listeners.forEach((cb) => cb()));
}

function Probe() {
  const { theme, resolved, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="resolved">{resolved}</span>
      <button onClick={() => setTheme("dark")}>dark</button>
      <button onClick={() => setTheme("system")}>system</button>
    </div>
  );
}

beforeEach(() => {
  stored.theme = "system";
  osDark = false;
  listeners.clear();
  installMatchMedia();
  document.documentElement.removeAttribute("data-theme");
});
afterEach(cleanup);

test("resolves system to the OS appearance and sets data-theme on <html>", async () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("theme").textContent).toBe("system"));
  expect(screen.getByTestId("resolved").textContent).toBe("light");
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
});

test("a live OS colour-scheme change re-resolves system", async () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("resolved").textContent).toBe("light"));

  setOsDark(true);
  expect(screen.getByTestId("resolved").textContent).toBe("dark");
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

test("an explicit choice overrides the OS and persists", async () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("theme").textContent).toBe("system"));

  act(() => screen.getByText("dark").click());
  expect(screen.getByTestId("theme").textContent).toBe("dark");
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  // The OS flipping to light does not change an explicit dark choice.
  setOsDark(false);
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  // The choice was persisted through the client.
  expect(stored.theme).toBe("dark");
});
