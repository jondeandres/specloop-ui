// Fake-backend registry contract (task 004).
//
// The e2e project-list spec drives the UI against these same `handleCommand`
// responses; this unit-level test pins the status-line format and the
// open/remove/non-workspace behaviour so a regression shows up fast and without
// a browser. The status line must match the Rust registry's `entry_for`
// (src-tauri/src/registry.rs): `"{done}/{total} done · {SIGNAL}"`.

import { afterEach, expect, test } from "vitest";

import {
  EMPTY_FOLDER_PATH,
  fixturePath,
  handleCommand,
  NON_EMPTY_FOLDER_PATH,
  NON_WORKSPACE_PATH,
  resetFakeBackend,
} from "../e2e/fake-backend";
import type { ProjectEntry } from "../../src/ipc/types/ProjectEntry";

afterEach(() => resetFakeBackend());

function open(path: string, name: string): ProjectEntry {
  return handleCommand("open_project", { path, name }) as ProjectEntry;
}

function list(): ProjectEntry[] {
  return handleCommand("list_projects") as ProjectEntry[];
}

test("open_project returns name, path and the one-line status", () => {
  const entry = open(fixturePath("in-progress"), "In Progress");
  expect(entry).toMatchObject({
    name: "In Progress",
    path: fixturePath("in-progress"),
    done: 1,
    total: 2,
    loop_signal: "CONTINUE",
    status_line: "1/2 done · CONTINUE",
  });
});

test("opening a non-workspace throws and stores nothing", () => {
  expect(() => open(NON_WORKSPACE_PATH, "Nope")).toThrow(/not a Specloop workspace/);
  expect(list()).toHaveLength(0);
});

test("remove_project drops only the entry; the workspace still reads", () => {
  open(fixturePath("done"), "Done");
  expect(list()).toHaveLength(1);

  expect(handleCommand("remove_project", { path: fixturePath("done") })).toBe(true);
  expect(list()).toHaveLength(0);

  // read_workspace still serves the fixture: no files were deleted.
  expect(() => handleCommand("read_workspace", { path: fixturePath("done") })).not.toThrow();
  // Removing again is a no-op, not an error.
  expect(handleCommand("remove_project", { path: fixturePath("done") })).toBe(false);
});

test("new_project scaffolds an empty folder into a fresh workspace and adds it", () => {
  const entry = handleCommand("new_project", {
    path: EMPTY_FOLDER_PATH,
    name: "Fresh",
  }) as ProjectEntry;
  expect(entry).toMatchObject({
    name: "Fresh",
    path: EMPTY_FOLDER_PATH,
    done: 0,
    total: 0,
    loop_signal: null,
    status_line: "0/0 done",
  });
  expect(list().map((p) => p.path)).toEqual([EMPTY_FOLDER_PATH]);
});

test("new_project refuses a non-empty folder and stores nothing", () => {
  expect(() => handleCommand("new_project", { path: NON_EMPTY_FOLDER_PATH, name: "No" })).toThrow(
    /not empty/,
  );
  expect(list()).toHaveLength(0);
});

test("list is ordered by add order and re-opening a path updates the name", () => {
  open(fixturePath("empty"), "Empty");
  open(fixturePath("done"), "Done");
  open(fixturePath("empty"), "Empty Renamed");

  const projects = list();
  expect(projects.map((p) => p.name)).toEqual(["Empty Renamed", "Done"]);
  expect(projects[0].status_line).toBe("0/0 done");
  expect(projects[1].status_line).toBe("2/2 done · DONE");
});
