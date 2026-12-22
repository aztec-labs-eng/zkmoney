import { defineConfig, devices } from "@playwright/test"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"

const PORT = Number(process.env.SMOKE_PORT ?? 5499)

const SLOW_MO = Number(process.env.E2E_SLOW_MO ?? 0)

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/support/global-setup.ts",
  workers: 1,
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
  maxFailures: process.env.CI ? 1 : 0,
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
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      args: ["--disable-dev-shm-usage"],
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
