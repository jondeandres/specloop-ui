import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Two Vitest projects: the frontend (src/, jsdom) and the sidecar (node).
// Playwright and cargo are run separately by `pnpm test:all`.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        test: {
          name: "frontend",
          root: ".",
          environment: "happy-dom",
          include: ["src/**/*.test.{ts,tsx}"],
        },
      },
      {
        test: {
          name: "sidecar",
          root: "./sidecar",
          environment: "node",
          include: ["src/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "release",
          root: ".",
          environment: "node",
          include: ["scripts/**/*.test.mjs"],
        },
      },
      {
        test: {
          name: "contract",
          root: ".",
          environment: "node",
          include: ["tests/contract/**/*.test.ts"],
        },
      },
    ],
  },
});
