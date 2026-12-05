import { useEffect, useState } from "react";

import PlanChat from "./PlanChat";
import SpecViewer from "./SpecViewer";
import TasksSection from "./TasksSection";
import { onWorkspaceChanged, readWorkspace } from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";
import type { Workspace } from "./ipc/types/Workspace";

/** Plan sub-tabs (prototype S2 subnav). Chat is R2; Spec is R3; Architecture is R5. */
const PLAN_TABS = [
  { id: "chat", label: "Chat" },
  { id: "spec", label: "Spec" },
  { id: "arch", label: "Architecture" },
] as const;
type PlanTabId = (typeof PLAN_TABS)[number]["id"];

/** The sections inside a project (R1). `id` feeds the `section-tab-${id}` testid. */
const SECTIONS = [
  { id: "plan", label: "Plan" },
  { id: "tasks", label: "Tasks" },
  { id: "impl", label: "Implementation" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

/**
 * The project shell (R1, prototype S0 header): a header with the project name,
 * its folder path and the Plan / Tasks / Implementation tabs, over the section
 * content. The rail (with "All projects" to return home) lives in AppShell. The
 * Tasks section (R6) renders from the workspace read on open; Plan and
 * Implementation are placeholders filled in by later tasks. The loop control in
 * the header arrives with task 025.
 */
export default function ProjectShell({ project }: { project: ProjectEntry }) {
  const [section, setSection] = useState<SectionId>("plan");
  const [planTab, setPlanTab] = useState<PlanTabId>("chat");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A comments → chat message (R3): set when the user sends from the Spec tab,
  // handed to PlanChat to post once on the Chat tab, then cleared.
  const [pendingChat, setPendingChat] = useState<string | null>(null);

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

  const done = workspace?.summary.done ?? project.done;
  const total = workspace?.summary.total ?? project.total;

  return (
    <>
      <header className="flex h-[var(--header-h)] items-center gap-4 border-b border-border px-4">
        <div className="flex flex-col leading-tight">
          <b className="font-semibold">{project.name}</b>
          <small className="font-mono text-[11px] text-text-3">{project.path}</small>
        </div>
        <div role="tablist" className="flex h-full gap-0.5">
          {SECTIONS.map((s) => {
            const selected = s.id === section;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                data-testid={`section-tab-${s.id}`}
                aria-selected={selected}
                onClick={() => setSection(s.id)}
                className={[
                  "flex items-center gap-1.5 border-b-2 px-2.5 font-medium",
                  selected
                    ? "border-accent text-text"
                    : "border-transparent text-text-2 hover:text-text",
                ].join(" ")}
              >
                {s.label}
                {s.id === "tasks" && total ? (
                  <span className="text-xs font-normal tabular-nums text-text-3">
                    {done}/{total}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <span className="flex-1" />
      </header>

      <section aria-label={SECTIONS.find((s) => s.id === section)!.label} className="min-h-0 overflow-auto">
        {renderSection()}
      </section>
    </>
  );

  function renderPlanTab() {
    if (planTab === "chat") {
      return (
        <PlanChat
          project={project.path}
          pendingSend={pendingChat}
          onPendingSent={() => setPendingChat(null)}
        />
      );
    }
    if (planTab === "spec") {
      // R3: the spec is part of the workspace read refetched on workspace-changed,
      // so an external edit re-renders. Empty state when docs/spec.md is missing
      // links to the chat (switches the sub-tab).
      if (error) {
        return (
          <p role="alert" className="p-6 text-st-blocked">
            {error}
          </p>
        );
      }
      if (!workspace) {
        return <p className="p-6 text-text-3">Loading spec…</p>;
      }
      return (
        <SpecViewer
          project={project.path}
          specMarkdown={workspace.spec_markdown}
          onGoToChat={() => setPlanTab("chat")}
          onSendToChat={(message) => {
            // Switch to Chat first so PlanChat is mounted and subscribed before
            // it posts the turn, then hand it the message to send.
            setPlanTab("chat");
            setPendingChat(message);
          }}
        />
      );
    }
    return (
      <div className="grid place-items-center p-10 text-text-3">
        {PLAN_TABS.find((t) => t.id === planTab)!.label} — coming soon.
      </div>
    );
  }

  function renderSection() {
    if (section === "plan") {
      return (
        <div className="grid h-full grid-rows-[auto_minmax(0,1fr)]">
          <div role="tablist" className="flex gap-0.5 border-b border-border px-4">
            {PLAN_TABS.map((t) => {
              const selected = t.id === planTab;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  data-testid={`plan-tab-${t.id}`}
                  aria-selected={selected}
                  onClick={() => setPlanTab(t.id)}
                  className={[
                    "border-b-2 px-2.5 py-2 text-sm font-medium",
                    selected ? "border-accent text-text" : "border-transparent text-text-2 hover:text-text",
                  ].join(" ")}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          {renderPlanTab()}
        </div>
      );
    }
    if (section !== "tasks") {
      const label = SECTIONS.find((s) => s.id === section)!.label;
      return (
        <div className="grid h-full place-items-center p-10 text-text-3">
          {label} section — coming soon.
        </div>
      );
    }
    if (error) {
      return (
        <p role="alert" className="p-6 text-st-blocked">
          {error}
        </p>
      );
    }
    if (!workspace) {
      return <p className="p-6 text-text-3">Loading tasks…</p>;
    }
    return <TasksSection workspace={workspace} />;
  }
}
