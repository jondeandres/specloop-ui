import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ThemeProvider } from "./theme/ThemeProvider";
import "./styles/app.css";

// E2E only: when the bundle is built with VITE_E2E=1 (the Playwright webServer
// does this), install the fake Tauri backend and expose its controls on `window`
// so specs can seed the folder picker and reset the in-memory registry. The
// import is dynamic and guarded, so it is tree-shaken out of production builds
// (docs/design.md, ADR-005).
async function maybeInstallFakeBackend(): Promise<void> {
  if (!import.meta.env.VITE_E2E) return;
  const fake = await import("../tests/e2e/fake-backend");
  fake.installFakeBackend();
  (window as unknown as { __fakeBackend: typeof fake }).__fakeBackend = fake;
}

maybeInstallFakeBackend().finally(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </React.StrictMode>,
  );
});
