import { defineConfig, devices } from "@playwright/test"

// E2e against the LOCAL SANDBOX stack (bring it up first: `pnpm sandbox:up`).
// Serves a production build via `vite preview` — the dev server's dep
// optimizer re-bundles mid-flow when WASM workers load and 404s the running
// page's lazy chunks (see vite.config.ts). Uses Playwright's own bundled
// Chromium (`playwright install`), so CI keeps browsers in ~/.cache/ms-playwright.
const PORT = Number(process.env.SMOKE_PORT ?? 5499)

// Vite bakes VITE_* at build time, so the two boot modes are two builds rather than a per-project
// env: the suite runs against the profile the sandbox stack serves on 8083, and E2E_REGISTRY_MODE
// (set by `test:e2e:smoke`) builds the address-registry bundle instead.
const bootModeEnv = process.env.E2E_REGISTRY_MODE
  ? {}
  : {
      VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
    }

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    launchOptions: {
      // --disable-dev-shm-usage: WASM proving churns a large heap; the default
      // /dev/shm is too small in headless/container runs and the tab crashes
      // ("target closed") — route shared memory to /tmp instead.
      args: ["--disable-dev-shm-usage"],
    },
  },
  webServer: {
    command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
    // Fake ingest origin baked into the build so analytics.spec.ts can observe
    // fireEvent's POSTs via route interception. Nothing listens on it: specs
    // that never grant consent send nothing, and a stray send fails silently.
    // Short EMAIL claim window so paylink.spec.ts can wait out expiry and
    // exercise the creator's post-expiry reclaim (direct links keep the real
    // window — their claim leg must not race it).
    env: {
      VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
      VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS: "90",
      ...bootModeEnv,
    },
    port: PORT,
    timeout: 420_000,
    reuseExistingServer: !!process.env.PW_REUSE_SERVER,
  },
})
