import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { getTheme, setTheme as persistTheme } from "../ipc/client";
import type { Theme } from "../ipc/types/Theme";

/** The resolved appearance that `data-theme` actually carries. */
export type ResolvedTheme = "light" | "dark";

interface ThemeContextValue {
  /** The user's preference: light, dark or system. */
  theme: Theme;
  /** What `system` currently resolves to (and what `data-theme` is set to). */
  resolved: ResolvedTheme;
  /** Change and persist the preference. */
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The OS preference right now, via `matchMedia`. */
function osTheme(): ResolvedTheme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/** Resolve a preference to an actual light/dark appearance. */
function resolve(theme: Theme, os: ResolvedTheme): ResolvedTheme {
  return theme === "system" ? os : theme;
}

/**
 * R12 / ADR-009 — theme management. Loads the persisted preference (defaulting to
 * `system`), resolves `system` to light/dark via `matchMedia` and keeps it live
 * when the OS setting changes, and always sets `data-theme` on `<html>` to the
 * resolved value. The choice is stored in the SQLite `settings` table through the
 * backend so it survives a restart.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("system");
  // Track the OS preference separately so a `system` choice re-resolves live.
  const [os, setOs] = useState<ResolvedTheme>(() => osTheme());

  // Load the persisted preference once on mount.
  useEffect(() => {
    let active = true;
    getTheme()
      .then((t) => {
        if (active) setThemeState(t);
      })
      .catch(() => {
        // Backend unreachable (should not happen): keep the `system` default.
      });
    return () => {
      active = false;
    };
  }, []);

  // Follow the OS colour-scheme while the app runs (matters for `system`).
  useEffect(() => {
    const mql = window.matchMedia(DARK_QUERY);
    const onChange = () => setOs(mql.matches ? "dark" : "light");
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const resolved = resolve(theme, os);

  // Always reflect the resolved appearance on <html> (tokens key off this).
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolved);
  }, [resolved]);

  const setTheme = useCallback((next: Theme) => {
    // Update the UI immediately, then persist; ignore a persistence failure
    // (the in-memory choice still applies for this session).
    setThemeState(next);
    persistTheme(next).catch(() => {});
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, resolved, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

/** Access the current theme, its resolved appearance and the setter. */
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within a ThemeProvider");
  return ctx;
}
