import { expect, test } from "vitest";
import { main } from "./index.js";

test("sidecar main is callable (scaffold)", () => {
  expect(() => main()).not.toThrow();
});
