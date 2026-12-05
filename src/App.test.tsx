import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import App from "./App";

afterEach(cleanup);

test("App renders the Specloop UI heading", () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: /specloop ui/i })).toBeTruthy();
});
