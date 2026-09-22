import { defineConfig, devices } from "@playwright/test"

// E2e against the LOCAL SANDBOX stack (bring it up first: `pnpm sandbox:up`).
// Serves a production build via `vite preview` — the dev server's dep
// optimizer re-bundles mid-flow when WASM workers load and 404s the running
// page's lazy chunks (see vite.config.ts). Uses Playwright's own bundled
// Chromium (`playwright install`), so CI keeps browsers in ~/.cache/ms-playwright.
const PORT = Number(process.env.SMOKE_PORT ?? 5499)

// Vite bakes VITE_* at build time; the suite runs against the profile the sandbox stack serves
// on 8083.
const bootModeEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
}

// Watching a flow run (`pnpm test:e2e:headed`): E2E_SLOW_MO pads every action so the UI is
// readable at human speed instead of flashing past.
const SLOW_MO = Number(process.env.E2E_SLOW_MO ?? 0)

export default defineConfig({
  testDir: "e2e",
  // Pulls the sandbox chain clock up to wall time before anything runs — see the file.
  globalSetup: "./e2e/support/global-setup.ts",
  workers: 1,
  // The preflight pins what Chromium's virtual authenticators report (attachment, backup flags,
  // PRF) before any product spec depends on it. A project dependency is what orders it: with one
  // worker Playwright otherwise runs files alphabetically, and "preflight" sorts after most of them.
  projects: [
    { name: "preflight", testMatch: /preflight\/.*\.spec\.ts/ },
    // The hand-off bridge has its own config (playwright.bridge.config.ts): two origins, no sandbox.
    {
      name: "wallet",
      testIgnore: [/preflight\//, /handoff-bridge\//],
      dependencies: ["preflight"],
    },
  ],
  timeout: 600_000,
  expect: { timeout: 30_000 },
  // CI abandons the shard on the first failure. These specs are minutes long and share one
  // helper, so a single wrong locator fails all of them the same way — and paying every
  // remaining timeout to be told that costs ~19 minutes before anything is reported. Locally the
  // run continues, where the whole picture is worth more than the wait.
  maxFailures: process.env.CI ? 1 : 0,
  // The HTML report is what CI uploads; `pnpm test:e2e:report` opens the last local one.
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    // A failed run has to be diagnosable from the artifact alone — these flows are minutes long
    // and mostly unreproducible locally. Trace carries the DOM/network/console timeline; the
    // video shows what the flow looked like when it stalled.
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      // --disable-dev-shm-usage: WASM proving churns a large heap; the default
      // /dev/shm is too small in headless/container runs and the tab crashes
      // ("target closed") — route shared memory to /tmp instead.
      args: ["--disable-dev-shm-usage"],
      slowMo: SLOW_MO,
    },
  },
  webServer: {
    command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
    // Fake ingest origin baked into the build so onboarding/consent.spec.ts can observe
    // fireEvent's POSTs via route interception. Nothing listens on it: specs
    // that never grant consent send nothing, and a stray send fails silently.
    // Short EMAIL claim window so paylink.spec.ts can wait out expiry and
    // exercise the creator's post-expiry reclaim (direct links keep the real
    // window — their claim leg must not race it). The grace is longer than
    // production's 100s on purpose: each mined block moves the local chain
    // clock a 72s slot, the PXE reads a note only once the tip is two blocks
    // past it, and the cancel needs one more block to land — a 100s grace is
    // gone before Cancel can be offered. It stays strictly below the email window
    // (creation rejects otherwise). paylink.spec.ts mirrors both numbers.
    env: {
      VITE_METRICS_ENVIRONMENT: "staging",
      VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
      // Product specs drive Chromium's virtual authenticators: the hybrid hint is for steering a
      // real sheet away from them (the preflight spec exercises the hint on its own), and their
      // fixed provider id has to be admitted on top of the measured set.
      VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
      // The suite still exercises email-locked links; the product build ships them off.
      VITE_EMAIL_LOCKED_LINKS: "true",
      VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS: "1200",
      VITE_E2E_PAYLINK_GRACE_SECONDS: "600",
      ...bootModeEnv,
      // The sandbox launcher pins account-service to 5060; the proxy default is 8060.
      ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
    },
    port: PORT,
    timeout: 420_000,
    reuseExistingServer: !!process.env.PW_REUSE_SERVER,
  },
})
