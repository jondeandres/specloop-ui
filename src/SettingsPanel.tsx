import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { getToolSettings, setToolSettings } from "./ipc/client";
import type { ToolSettings } from "./ipc/types/ToolSettings";
import type { Theme } from "./ipc/types/Theme";
import { useTheme } from "./theme/ThemeProvider";

/**
 * ADR-007 — the settings panel: shows the resolved `node` and `claude` paths (or
 * the error naming the setting to fix) and lets the user override either path.
 * Reachable from the project list. Saving re-resolves and shows the new result.
 */
export default function SettingsPanel({ onBack }: { onBack: () => void }) {
  const [settings, setSettings] = useState<ToolSettings | null>(null);
  const [node, setNode] = useState("");
  const [claude, setClaude] = useState("");
  const [error, setError] = useState<string | null>(null);

  function apply(s: ToolSettings) {
    setSettings(s);
    setNode(s.overrides.node);
    setClaude(s.overrides.claude);
  }

  useEffect(() => {
    getToolSettings()
      .then(apply)
      .catch((e) => setError(String(e)));
  }, []);

  async function handleSave() {
    setError(null);
    try {
      apply(await setToolSettings(node, claude));
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
        <button onClick={onBack}>← Projects</button>
        <h1 style={{ margin: 0 }}>Settings</h1>
      </header>

      <section aria-label="Tool paths" style={{ marginTop: "1rem", maxWidth: 640 }}>
        <h2>Tool paths</h2>
        <p style={{ color: "var(--text-2)" }}>
          Specloop UI needs <code>node</code> and <code>claude</code>. They are found via your
          login shell; set a path below to override that.
        </p>

        {error && (
          <p role="alert" style={{ color: "var(--st-blocked)" }}>
            {error}
          </p>
        )}

        {settings?.error && (
          <p role="alert" style={{ color: "var(--st-blocked)" }}>
            {toolErrorMessage(settings)}
          </p>
        )}

        {settings?.paths && (
          <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "0.25rem 1rem" }}>
            <dt style={{ fontWeight: 600 }}>node</dt>
            <dd data-testid="resolved-node" style={{ margin: 0 }}>
              {settings.paths.node}
            </dd>
            <dt style={{ fontWeight: 600 }}>claude</dt>
            <dd data-testid="resolved-claude" style={{ margin: 0 }}>
              {settings.paths.claude}
            </dd>
          </dl>
        )}

        <div style={{ display: "grid", gap: "0.75rem", marginTop: "1rem" }}>
          <label style={{ display: "grid", gap: "0.25rem" }}>
            <span>node path override</span>
            <input
              aria-label="node path override"
              value={node}
              onChange={(e) => setNode(e.target.value)}
              placeholder="leave blank to use the login shell"
            />
          </label>
          <label style={{ display: "grid", gap: "0.25rem" }}>
            <span>claude path override</span>
            <input
              aria-label="claude path override"
              value={claude}
              onChange={(e) => setClaude(e.target.value)}
              placeholder="leave blank to use the login shell"
            />
          </label>
          <div>
            <button onClick={handleSave}>Save</button>
          </div>
        </div>
      </section>

      <AppearanceSection />
    </main>
  );
}

/** The three theme choices, each with its lucide icon (prototype S10). */
const THEME_OPTIONS: { value: Theme; label: string; Icon: typeof Sun }[] = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
];

/**
 * The Appearance block (S10, R12): Light / Dark / System as a radiogroup. The
 * same choice is also reachable from the rail and the command palette (R13);
 * `useTheme` persists it through the backend.
 */
function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  return (
    <section aria-label="Appearance" style={{ marginTop: "2rem", maxWidth: 640 }}>
      <h2>Appearance</h2>
      <div role="radiogroup" aria-label="Theme" style={{ display: "flex", gap: "0.5rem" }}>
        {THEME_OPTIONS.map(({ value, label, Icon }) => {
          const selected = theme === value;
          return (
            <button
              key={value}
              role="radio"
              aria-checked={selected}
              data-testid={`theme-${value}`}
              onClick={() => setTheme(value)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "6px 12px",
                borderRadius: "var(--r-md)",
                border: selected ? "1px solid var(--accent)" : "1px solid var(--border)",
                // Selected is the prototype's primary button: accent fill with
                // its paired foreground (high contrast in both themes).
                background: selected ? "var(--accent)" : "var(--bg)",
                color: selected ? "var(--accent-fg)" : "var(--text)",
                fontWeight: selected ? "var(--fw-semibold)" : "var(--fw-regular)",
                cursor: "pointer",
              }}
            >
              <Icon size={16} aria-hidden />
              {label}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** The human-readable message for a resolution error, mirroring the Rust `Display`. */
function toolErrorMessage(settings: ToolSettings): string {
  const e = settings.error;
  if (!e) return "";
  switch (e.kind) {
    case "missing_tool":
      return `could not find ${e.tool}: set its path in Settings ("${e.setting}")`;
    case "node_too_old":
      return `node ${e.found} is too old (need >= ${e.minimum}): set a newer node in Settings ("${e.setting}")`;
    case "shell_failed":
      return `could not ask the login shell for the tool paths: ${e.message}`;
  }
}
