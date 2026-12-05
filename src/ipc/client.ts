// Typed IPC client over Tauri's `invoke`. One thin wrapper per backend command;
// the payload types are generated from Rust (ADR-005). Keeping the calls here
// means components never touch `invoke` directly and the e2e fake backend only
// has to answer these command names.

import { invoke } from "@tauri-apps/api/core";

import type { ProjectEntry } from "./types/ProjectEntry";
import type { Workspace } from "./types/Workspace";

/** List every project in the registry with its current one-line status. */
export function listProjects(): Promise<ProjectEntry[]> {
  return invoke<ProjectEntry[]>("list_projects");
}

/**
 * Add/open a project folder. Rejects (throws) when the folder is not a Specloop
 * workspace; the message is suitable to show to the user.
 */
export function openProject(path: string, name: string): Promise<ProjectEntry> {
  return invoke<ProjectEntry>("open_project", { path, name });
}

/** Remove a project from the registry (no files are deleted). */
export function removeProject(path: string): Promise<boolean> {
  return invoke<boolean>("remove_project", { path });
}

/**
 * Create a new project: scaffold the (empty) folder as a Specloop workspace and
 * add it. Rejects (throws) when the folder is not empty; the message is suitable
 * to show to the user.
 */
export function newProject(path: string, name: string): Promise<ProjectEntry> {
  return invoke<ProjectEntry>("new_project", { path, name });
}

/**
 * Read a project's full workspace (spec/design markdown, tasks, spec-changes,
 * progress and the computed summary) for the read-only sections (R6+). Rejects
 * (throws) if the folder cannot be read.
 */
export function readWorkspace(path: string): Promise<Workspace> {
  return invoke<Workspace>("read_workspace", { path });
}
