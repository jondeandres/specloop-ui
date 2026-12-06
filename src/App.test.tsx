import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import App from "./App";
import { ThemeProvider } from "./theme/ThemeProvider";

afterEach(cleanup);

test("App renders the shell with the project rail and home", () => {
  // The app needs a ThemeProvider (the rail's theme toggle reads it); the IPC
  // calls reject under happy-dom and are swallowed, leaving the empty home.
  render(
    <ThemeProvider>
      <App />
    </ThemeProvider>,
  );
  // The always-visible rail and the home heading render without a backend.
  expect(screen.getByRole("navigation", { name: /projects/i })).toBeTruthy();
  expect(screen.getByRole("heading", { name: /^projects$/i })).toBeTruthy();
});
