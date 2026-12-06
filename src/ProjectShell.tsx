import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import * as Tabs from "@radix-ui/react-tabs";

import PlanChat from "./PlanChat";
import ArchitectureView from "./ArchitectureView";
import SpecViewer from "./SpecViewer";
import SpecProposal from "./proposals/SpecProposal";
import { PROPOSAL_REJECT_MESSAGE } from "./proposals/reject";
import TasksSection from "./TasksSection";
import RunControlHeader from "./run/RunControlHeader";
import ImplementationSection from "./run/ImplementationSection";
import { useRun } from "./run/useRun";
import {
  decidePlanProposal,
  deleteComment,
  listComments,
  onPlanChatProposal,
  onWorkspaceChanged,
  readWorkspace,
  type PlanChatProposal,
} from "./ipc/client";
import type { ProjectEntry } from "./ipc/types/ProjectEntry";
import type { Comment } from "./ipc/types/Comment";
import type { Workspace } from "./ipc/types/Workspace";
import type { PlanTab, Section } from "./palette/commands";
import type { RunControlInput, RunPhase } from "./run/control";

/**
 * The open project's controls the command palette (R13) drives from App: jump to
 * a section/sub-tab, start/stop the run, sync tasks, and read the run-control
 * inputs that decide whether Start is available (R7).
 */
export interface ProjectShellHandle {
  navigate: (section: Section, planTab?: PlanTab) => void;
  startRun: () => void;
  stopRun: () => void;
  syncTasks: () => void;
  runPhase: RunPhase;
  runControlInput: RunControlInput;
  unsyncedChanges: number;
}

/** The message the "Sync tasks" action posts to the plan chat (R4/R6). */
const TASKS_SYNC_MESSAGE = "/specloop:tasks-sync";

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
 * the header arrives with task 025. A `ProjectShellHandle` ref lets the command
 * palette (R13) drive navigation and the run from App.
 */
const ProjectShell = forwardRef<ProjectShellHandle, {
  project: ProjectEntry;
  /** Reports whether a run is active, so the app can confirm on quit (R7). */
  onRunActiveChange?: (active: boolean) => void;
}>(function ProjectShell({ project, onRunActiveChange }, ref) {
  const [section, setSection] = useState<SectionId>("plan");
  const [planTab, setPlanTab] = useState<PlanTabId>("chat");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A comments → chat message (R3): set when the user sends from the Spec tab,
  // handed to PlanChat to post once on the Chat tab, then cleared.
  const [pendingChat, setPendingChat] = useState<string | null>(null);
  // A pending spec proposal (R4): set when the agent proposes an edit to
  // docs/spec.md; the Spec tab shows the diff until the user decides.
  const [proposal, setProposal] = useState<PlanChatProposal | null>(null);
  // The open comments when a proposal arrives, offered for "mark resolved".
  const [proposalComments, setProposalComments] = useState<Comment[]>([]);
  // After an accepted edit (R4, prototype S4b): show the accepted banner that
  // offers Sync tasks. Cleared on Later or when the user leaves the Spec tab.
  const [accepted, setAccepted] = useState(false);
  // R7: the live run state (loop pill + Start/Resume/Stop) and the controls.
  const run = useRun(project.path);

  // Let the app confirm-on-quit while a run is active (R7, prototype S9).
  useEffect(() => {
    onRunActiveChange?.(run.isActive);
  }, [run.isActive, onRunActiveChange]);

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

  // R4: the agent proposes a spec edit. Show the diff on the Spec tab whatever
  // sub-tab is open, so switch to it and load the open comments for "mark
  // resolved on accept". The subscription is separate from the chat transcript's.
  useEffect(() => {
    const unlisten = onPlanChatProposal(project.path, (p) => {
      setAccepted(false);
      setProposal(p);
      setSection("plan");
      setPlanTab("spec");
      listComments(project.path)
        .then(setProposalComments)
        .catch(() => setProposalComments([]));
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
  }, [project.path]);

  // Send `/specloop:tasks-sync` into the plan chat (R4/R6), from the accepted
  // banner or the Tasks unsynced banner.
  function syncTasks() {
    setPlanTab("chat");
    setSection("plan");
    setPendingChat(TASKS_SYNC_MESSAGE);
    setAccepted(false);
  }

  // Accept the pending proposal (R4): allow the edit, resolve the ticked
  // comments, and show the accepted banner offering Sync tasks.
  function acceptProposal(resolveIds: number[]) {
    if (!proposal) return;
    decidePlanProposal(project.path, proposal.id, true, "").catch(() => {});
    Promise.all(resolveIds.map((id) => deleteComment(id).catch(() => false))).catch(() => {});
    setProposal(null);
    setProposalComments([]);
    setAccepted(true);
  }

  // Reject the pending proposal (R4): deny the edit; the spec is unchanged.
  function rejectProposal() {
    if (!proposal) return;
    decidePlanProposal(project.path, proposal.id, false, PROPOSAL_REJECT_MESSAGE).catch(() => {});
    setProposal(null);
    setProposalComments([]);
  }

  const done = workspace?.summary.done ?? project.done;
  const total = workspace?.summary.total ?? project.total;
  const unsyncedChanges = workspace?.summary.unsynced_changes ?? 0;
  // Unresolved open questions (R9) block Resume until "Resolve" clears them.
  const openQuestions = workspace?.summary.open_questions.length ?? 0;

  // Expose the open project's navigation and run controls to App so the command
  // palette (R13) can drive them. Updates whenever the inputs it reads change.
  useImperativeHandle(
    ref,
    () => ({
      navigate: (s, t) => {
        setSection(s);
        if (t) setPlanTab(t);
      },
      startRun: () => void run.start(),
      stopRun: () => void run.stop(),
      syncTasks,
      runPhase: run.state.phase,
      runControlInput: {
        done,
        total,
        unsyncedChanges,
        lastSignal: workspace?.summary.last_signal ?? null,
        externalLockHolder: run.state.externalLockHolder,
        openQuestions,
      },
      unsyncedChanges,
    }),
    [done, total, unsyncedChanges, openQuestions, workspace, run.state.phase, run.state.externalLockHolder],
  );

  return (
    // `contents`: the header and the active panel stay the main area's grid rows.
    <Tabs.Root
      value={section}
      onValueChange={(v) => setSection(v as SectionId)}
      className="contents"
    >
      <header className="flex h-[var(--header-h)] items-center gap-4 border-b border-border px-4">
        {/* min-w-0 + truncate: a long name/path must not push the header past
            the 980px minimum window (R12, task 039). */}
        <div className="flex min-w-0 flex-col leading-tight">
          <b className="truncate font-semibold">{project.name}</b>
          <small className="truncate font-mono text-[11px] text-text-3" title={project.path}>
            {project.path}
          </small>
        </div>
        <Tabs.List aria-label="Sections" className="flex h-full gap-0.5">
          {SECTIONS.map((s) => (
            <Tabs.Trigger
              key={s.id}
              value={s.id}
              data-testid={`section-tab-${s.id}`}
              className="flex items-center gap-1.5 border-b-2 border-transparent px-2.5 font-medium text-text-2 hover:text-text data-[state=active]:border-accent data-[state=active]:text-text"
            >
              {s.label}
              {s.id === "tasks" && total ? (
                <span className="text-xs font-normal tabular-nums text-text-3">
                  {done}/{total}
                </span>
              ) : null}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <span className="flex-1" />
        <RunControlHeader
          state={run.state}
          onStart={() => void run.start()}
          onStop={() => void run.stop()}
          summary={{
            done,
            total,
            unsyncedChanges,
            lastSignal: workspace?.summary.last_signal ?? null,
            openQuestions,
          }}
        />
      </header>

      {SECTIONS.map((s) => (
        <Tabs.Content key={s.id} value={s.id} className="min-h-0 overflow-auto">
          {s.id === section ? renderSection() : null}
        </Tabs.Content>
      ))}
    </Tabs.Root>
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
      // R4: a pending proposal replaces the spec view with the diff (prototype S4)
      // until the user accepts or rejects it.
      if (proposal) {
        return (
          <SpecProposal
            path={proposal.path}
            before={proposal.before}
            after={proposal.after}
            comments={proposalComments}
            onAccept={acceptProposal}
            onReject={rejectProposal}
          />
        );
      }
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
        <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
          {accepted ? <AcceptedBanner workspace={workspace} onSync={syncTasks} onLater={() => setAccepted(false)} /> : null}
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
        </div>
      );
    }
    // R5: the Architecture view renders docs/design.md (part of the workspace read
    // refetched on workspace-changed) with Mermaid blocks drawn as diagrams. The
    // empty state asks the agent for the design via the chat.
    if (planTab === "arch") {
      if (error) {
        return (
          <p role="alert" className="p-6 text-st-blocked">
            {error}
          </p>
        );
      }
      if (!workspace) {
        return <p className="p-6 text-text-3">Loading design…</p>;
      }
      return (
        <ArchitectureView
          designMarkdown={workspace.design_markdown}
          onAskForDesign={() => {
            // Switch to Chat first so PlanChat is mounted and subscribed before it
            // posts the turn, then hand it the design-review request.
            setPlanTab("chat");
            setPendingChat("/specloop:design-review");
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
        <Tabs.Root
          value={planTab}
          onValueChange={(v) => setPlanTab(v as PlanTabId)}
          className="grid h-full grid-rows-[auto_minmax(0,1fr)]"
        >
          <Tabs.List aria-label="Plan" className="flex gap-0.5 border-b border-border px-4">
            {PLAN_TABS.map((t) => (
              <Tabs.Trigger
                key={t.id}
                value={t.id}
                data-testid={`plan-tab-${t.id}`}
                className="border-b-2 border-transparent px-2.5 py-2 text-sm font-medium text-text-2 hover:text-text data-[state=active]:border-accent data-[state=active]:text-text"
              >
                {t.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          {PLAN_TABS.map((t) => (
            <Tabs.Content
              key={t.id}
              value={t.id}
              className="grid min-h-0 grid-rows-[minmax(0,1fr)]"
            >
              {t.id === planTab ? renderPlanTab() : null}
            </Tabs.Content>
          ))}
        </Tabs.Root>
      );
    }
    if (section === "impl") {
      return (
        <ImplementationSection
          state={run.state}
          tasks={workspace?.tasks ?? []}
          summary={workspace?.summary ?? null}
          specChanges={workspace?.spec_changes ?? []}
          openQuestions={workspace?.summary.open_questions ?? []}
          lastSignal={workspace?.summary.last_signal ?? null}
          onAnswer={(id, answers) => void run.answer(id, answers)}
          onResolve={() => void run.resolve()}
          onSyncTasks={syncTasks}
        />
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
    return <TasksSection workspace={workspace} onSyncTasks={syncTasks} />;
  }
});

export default ProjectShell;

/**
 * The accepted-edit banner (R4, prototype S4b): after an accepted spec edit it
 * confirms the change and offers Sync tasks (or Later). It names the newest
 * unsynced spec change from the refetched workspace when one has appeared (the
 * spec-edit skill logs `C00N` and the watcher refetches), else a generic line.
 */
function AcceptedBanner({
  workspace,
  onSync,
  onLater,
}: {
  workspace: Workspace;
  onSync: () => void;
  onLater: () => void;
}) {
  const unsynced = workspace.spec_changes.filter((c) => !c.synced);
  const newest = unsynced[unsynced.length - 1];
  return (
    <div
      role="status"
      data-testid="proposal-accepted"
      className="flex items-center gap-2.5 border-b border-border bg-st-done-bg px-4 py-2 text-sm"
    >
      <CheckCircle2 size={16} className="text-st-done" aria-hidden="true" />
      <p className="m-0 flex-1">
        {newest ? (
          <>
            Accepted. The agent logged it as <b className="font-mono">{newest.id}</b>, not yet synced to tasks.
          </>
        ) : (
          <>Accepted. The agent will log the change and commit it.</>
        )}
      </p>
      <button type="button" data-testid="sync-tasks" className="btn btn-pri" onClick={onSync}>
        Sync tasks
      </button>
      <button type="button" className="btn btn-ghost" onClick={onLater}>
        Later
      </button>
    </div>
  );
}
