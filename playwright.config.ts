import { defineConfig, devices } from "@playwright/test";

// Playwright cannot drive the Tauri webview on macOS, so the e2e suite drives the
// Vite build in Chromium with Tauri IPC mocked (see docs/design.md, ADR-005).
// `webServer` builds and serves the production bundle before the tests run.
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm build && pnpm preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
