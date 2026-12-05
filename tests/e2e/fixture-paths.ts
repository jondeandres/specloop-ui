// Synthetic folder paths shared by the fake backend and the e2e specs. Kept free
// of any JSON/snapshot imports so Playwright's Node loader can import it directly
// (the spec file runs in Node, outside Vite).

export const FIXTURE_WORKSPACES = [
  "empty",
  "spec-only",
  "in-progress",
  "blocked",
  "done",
] as const;

export type FixtureWorkspace = (typeof FIXTURE_WORKSPACES)[number];

/** Synthetic absolute path the fake backend keys a fixture workspace on. */
export function fixturePath(name: FixtureWorkspace): string {
  return `/fixtures/${name}`;
}

/** A folder path the fake backend treats as "not a Specloop workspace". */
export const NON_WORKSPACE_PATH = "/not-a-workspace";
