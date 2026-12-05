import { defineConfig, devices } from "@playwright/test";

// Playwright cannot drive the Tauri webview on macOS, so the e2e suite drives the
// Vite build in Chromium with Tauri IPC mocked (see docs/design.md, ADR-005).
// `webServer` builds and serves the production bundle before the tests run, unless
// E2E_PREBUILT=1 says the bundle in dist/ is already an e2e build (`pnpm test:e2e`).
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
    // VITE_E2E=1 makes the bundle install the fake Tauri backend (src/main.tsx).
    command: process.env.E2E_PREBUILT
      ? "pnpm preview --port 4173 --strictPort"
      : "VITE_E2E=1 pnpm build && pnpm preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
