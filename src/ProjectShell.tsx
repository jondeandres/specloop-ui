import { useState } from "react";

import type { ProjectEntry } from "./ipc/types/ProjectEntry";

/** The sections inside a project (R1). Content arrives in later tasks. */
const SECTIONS = ["Plan", "Tasks", "Implementation"] as const;
type Section = (typeof SECTIONS)[number];

/**
 * R1 — the project shell: the user switches between the Plan, Tasks and
 * Implementation sections and can go back to the project list. The section
 * bodies are placeholders here; later tasks fill them in.
 */
export default function ProjectShell({
  project,
  onBack,
}: {
  project: ProjectEntry;
  onBack: () => void;
}) {
  const [section, setSection] = useState<Section>("Plan");

  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
        <button onClick={onBack}>← Projects</button>
        <h1 style={{ margin: 0 }}>{project.name}</h1>
      </header>

      <nav style={{ display: "flex", gap: "0.5rem", margin: "1rem 0" }}>
        {SECTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setSection(s)}
            aria-current={s === section ? "page" : undefined}
            style={{ fontWeight: s === section ? 700 : 400 }}
          >
            {s}
          </button>
        ))}
      </nav>

      <section aria-label={section}>
        <h2>{section}</h2>
        <p style={{ color: "#777" }}>{section} section — coming soon.</p>
      </section>
    </main>
  );
}
