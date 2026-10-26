import { defineConfig, devices } from "@playwright/test"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"

// E2e against the LOCAL SANDBOX stack (bring it up first: `pnpm sandbox:up`).
// Serves a production build via `vite preview` — the dev server's dep
// optimizer re-bundles mid-flow when WASM workers load and 404s the running
// page's lazy chunks (see vite.config.ts). Uses Playwright's own bundled
// Chromium (`playwright install`), so CI keeps browsers in ~/.cache/ms-playwright.
const PORT = Number(process.env.SMOKE_PORT ?? 5499)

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
    {
      name: "wallet",
      testIgnore: [/preflight\//],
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
  retries: 0,
  outputDir: process.env.E2E_REPORT_DIR
    ? `${process.env.E2E_REPORT_DIR}/test-results`
    : "test-results",
  reporter: [
    ["list"],
    [
      "html",
      {
        open: "never",
        outputFolder: process.env.E2E_REPORT_DIR
          ? `${process.env.E2E_REPORT_DIR}/html`
          : "playwright-report",
      },
    ],
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    // A missing or covered control is a UI failure, not a reason to consume the remainder of the
    // ten-minute flow timeout. Slow chain work has its own explicit assertion timeouts.
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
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
      // E2E_COVERAGE_PORT opens the port global-setup.ts records coverage through.
      args: [
        "--disable-dev-shm-usage",
        ...(process.env.E2E_COVERAGE_PORT
          ? [`--remote-debugging-port=${process.env.E2E_COVERAGE_PORT}`]
          : []),
      ],
      slowMo: SLOW_MO,
    },
  },
  webServer: sharedStack()
    ? undefined
    : {
        command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
        env: e2eBuildEnv,
        port: PORT,
        timeout: 420_000,
        reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      },
})
