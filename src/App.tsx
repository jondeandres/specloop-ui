import { useState } from "react";

import ProjectList from "./ProjectList";
import ProjectShell from "./ProjectShell";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/**
 * Top-level routing (R1): the project list, or — once a project is opened — its
 * shell. Back from the shell returns to the list.
 */
export default function App() {
  const [open, setOpen] = useState<ProjectEntry | null>(null);

  return open ? (
    <ProjectShell project={open} onBack={() => setOpen(null)} />
  ) : (
    <ProjectList onOpen={setOpen} />
  );
}
