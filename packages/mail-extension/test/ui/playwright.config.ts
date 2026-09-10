import { defineConfig } from "@playwright/test"

/**
 * The screenshot harness, kept out of `pnpm test:browser`: it asserts nothing, and its live mode
 * proves a whole chain for the sake of a picture.
 *
 *   npx playwright test -c test/ui/playwright.config.ts
 */
export default defineConfig({
  testDir: ".",
  // Its own, so the wipe Playwright does at startup never reaches the PNGs in test-results/ui.
  outputDir: "../../test-results/ui-runs",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45 * 60_000,
  reporter: [["list"]],
  use: { trace: "off", video: "off" },
})
