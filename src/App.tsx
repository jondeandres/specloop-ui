import { useState } from "react";

import ProjectList from "./ProjectList";
import ProjectShell from "./ProjectShell";
import SettingsPanel from "./SettingsPanel";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/**
 * Top-level routing (R1): the project list, a project's shell once one is
 * opened, or the settings panel (ADR-007). Back from either returns to the list.
 */
export default function App() {
  const [open, setOpen] = useState<ProjectEntry | null>(null);
  const [settings, setSettings] = useState(false);

  if (settings) {
    return <SettingsPanel onBack={() => setSettings(false)} />;
  }
  if (open) {
    return <ProjectShell project={open} onBack={() => setOpen(null)} />;
  }
  return <ProjectList onOpen={setOpen} onSettings={() => setSettings(true)} />;
}
