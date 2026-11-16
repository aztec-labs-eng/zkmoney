import { defineConfig, devices } from "@playwright/test"

/**
 * The engine page in Chromium against a local sandbox (e2e/README.md). Both previews must be up:
 * the web wallet on WALLET_URL, the engine page on ENGINE_PAGE_URL. Never part of `pnpm test`.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: /\.spec\.ts$/,
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  timeout: 3_600_000,
  expect: { timeout: 30_000 },
  retries: 0,
  outputDir: process.env.E2E_REPORT_DIR ?? "test-results",
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.WALLET_URL ?? "http://localhost:5499",
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { args: ["--disable-dev-shm-usage"] },
  },
})
