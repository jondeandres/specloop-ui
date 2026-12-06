import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { StatusPill } from "./components/status/StatusPill";
import { getToolSettings, setToolSettings } from "./ipc/client";
import type { ToolSettings } from "./ipc/types/ToolSettings";
import type { Theme } from "./ipc/types/Theme";
import { useTheme } from "./theme/ThemeProvider";

/**
 * The settings screen (S10, R12/ADR-007): the tools the agent sidecar needs
 * (node, claude) with their resolved paths or the error naming the setting to
 * fix and an override for each, and the Appearance block (Light / Dark / System).
 * Reachable from the rail; rendered inside AppShell's main area.
 */
export default function SettingsPanel() {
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

  const toolError = settings?.error ? toolErrorMessage(settings) : null;

  return (
    <div className="row-span-2 overflow-auto px-8 py-7" data-testid="settings">
      <h2 className="mb-1 text-2xl font-semibold tracking-tight">Settings</h2>
      <p className="mb-5 text-text-2">Tools the agent sidecar needs, and how the app looks.</p>

      <section
        aria-label="Tools"
        className="mb-4 max-w-[720px] rounded-lg border border-border bg-bg p-5"
      >
        <h3 className="mb-1 text-md font-semibold">Tools</h3>
        <p className="mb-3.5 text-text-2">
          Found through your login shell at startup. An override wins over what is found.
        </p>

        {error && (
          <p role="alert" className="mb-2 text-st-blocked">
            {error}
          </p>
        )}

        <div className="mb-3 grid gap-1">
          <label htmlFor="ov-node" className="font-medium">
            node
          </label>
          {settings?.paths && (
            <div className="flex items-center gap-2">
              <StatusPill status="done" label="Found" />
              <span data-testid="resolved-node" className="font-mono text-text-2">
                {settings.paths.node}
              </span>
            </div>
          )}
          <input
            id="ov-node"
            className="input font-mono"
            aria-label="node path override"
            value={node}
            onChange={(e) => setNode(e.target.value)}
            placeholder="Override path (optional)"
          />
        </div>

        <div className="mb-3 grid gap-1" data-testid="tool-error">
          <label htmlFor="ov-claude" className="font-medium">
            claude
          </label>
          {settings?.paths ? (
            <div className="flex items-center gap-2">
              <StatusPill status="done" label="Found" />
              <span data-testid="resolved-claude" className="font-mono text-text-2">
                {settings.paths.claude}
              </span>
            </div>
          ) : toolError ? (
            <div role="alert" className="flex items-center gap-2">
              <StatusPill
                status="blocked"
                label={settings?.error?.kind === "claude_too_old" ? "Too old" : "Not found"}
              />
              <span className="text-st-blocked">{toolError}</span>
            </div>
          ) : null}
          <input
            id="ov-claude"
            className="input font-mono"
            aria-label="claude path override"
            value={claude}
            onChange={(e) => setClaude(e.target.value)}
            placeholder="/path/to/claude"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-pri" onClick={handleSave}>
            Save overrides
          </button>
        </div>
      </section>

      <AppearanceSection />
    </div>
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
    <section aria-label="Appearance" className="max-w-[720px] rounded-lg border border-border bg-bg p-5">
      <h3 className="mb-2.5 text-md font-semibold">Appearance</h3>
      <div role="radiogroup" aria-label="Theme" className="flex gap-2">
        {THEME_OPTIONS.map(({ value, label, Icon }) => {
          const selected = theme === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`theme-${value}`}
              onClick={() => setTheme(value)}
              // Selected is the prototype's primary button (accent fill); both
              // variants are token-driven via the shared .btn classes.
              className={selected ? "btn btn-pri" : "btn"}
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
    case "claude_too_old":
      return `Update Claude Code to ≥ ${e.minimum} (found ${e.found}): older versions cannot hold spec edits for review`;
    case "shell_failed":
      return `could not ask the login shell for the tool paths: ${e.message}`;
  }
}
