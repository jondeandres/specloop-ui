/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set to "1" by the Playwright webServer so the bundle installs the fake backend. */
  readonly VITE_E2E?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
