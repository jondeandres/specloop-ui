// Synthetic folder paths shared by the fake backend and the e2e specs. Kept free
// of any JSON/snapshot imports so Playwright's Node loader can import it directly
// (the spec file runs in Node, outside Vite).

export const FIXTURE_WORKSPACES = [
  "empty",
  "spec-only",
  "in-progress",
  "blocked",
  "done",
  "tasks-rich",
] as const;

export type FixtureWorkspace = (typeof FIXTURE_WORKSPACES)[number];

/** Synthetic absolute path the fake backend keys a fixture workspace on. */
export function fixturePath(name: FixtureWorkspace): string {
  return `/fixtures/${name}`;
}

/** A folder path the fake backend treats as "not a Specloop workspace". */
export const NON_WORKSPACE_PATH = "/not-a-workspace";

/**
 * An empty folder the fake backend lets "New project" initialize: after init it
 * becomes a fresh (0/0, no signal) workspace and is added to the registry.
 */
export const EMPTY_FOLDER_PATH = "/empty-folder";

/** A non-empty folder "New project" refuses (it is not empty). */
export const NON_EMPTY_FOLDER_PATH = "/non-empty-folder";
