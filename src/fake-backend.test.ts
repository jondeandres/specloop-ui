import { expect, test } from "vitest";
import {
  FIXTURE_WORKSPACES,
  handleCommand,
} from "../tests/e2e/fake-backend";

test("handleCommand answers ping", () => {
  expect(handleCommand("ping")).toBe("pong");
});

test("handleCommand lists the fixture workspaces", () => {
  expect(handleCommand("list_fixture_workspaces")).toEqual([
    "empty",
    "spec-only",
    "in-progress",
    "blocked",
    "done",
    "tasks-rich",
  ]);
  expect(FIXTURE_WORKSPACES).toHaveLength(6);
});

test("handleCommand throws for an unknown command", () => {
  expect(() => handleCommand("nope")).toThrow(/no handler/);
});
