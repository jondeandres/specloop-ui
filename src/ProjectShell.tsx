import { useEffect, useState } from "react";

import TasksSection from "./TasksSection";
import { onWorkspaceChanged, readWorkspace } from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";
import type { Workspace } from "./ipc/types/Workspace";

/** The sections inside a project (R1). Content arrives in later tasks. */
const SECTIONS = ["Plan", "Tasks", "Implementation"] as const;
type Section = (typeof SECTIONS)[number];

/**
 * R1 — the project shell: the user switches between the Plan, Tasks and
 * Implementation sections and can go back to the project list. The Tasks
 * section (R6) renders from the project's workspace, read on open; Plan and
 * Implementation are placeholders filled in by later tasks.
 */
export default function ProjectShell({
  project,
  onBack,
}: {
  project: ProjectEntry;
  onBack: () => void;
}) {
  const [section, setSection] = useState<Section>("Plan");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    function load() {
      readWorkspace(project.path)
        .then((ws) => {
          if (!cancelled) setWorkspace(ws);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
    }

    load();

    // R11: the backend already watches every registered project (ADR-006), so the
    // shell only subscribes and refetches on change — it never starts or stops the
    // watch. The subscription is dropped on cleanup (going back to the list).
    const unlisten = onWorkspaceChanged(project.path, load);

    return () => {
      cancelled = true;
      unlisten.then((off) => off()).catch(() => {});
    };
  }, [project.path]);

  function renderSection() {
    if (section !== "Tasks") {
      return <p style={{ color: "var(--text-3)" }}>{section} section — coming soon.</p>;
    }
    if (error) {
      return (
        <p role="alert" style={{ color: "var(--st-blocked)" }}>
          {error}
        </p>
      );
    }
    if (!workspace) {
      return <p style={{ color: "var(--text-3)" }}>Loading tasks…</p>;
    }
    return <TasksSection workspace={workspace} />;
  }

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
        {renderSection()}
      </section>
    </main>
  );
}
