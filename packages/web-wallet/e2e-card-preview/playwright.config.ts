import { defineConfig, devices } from "@playwright/test"

// Standalone config for the card dev-preview smoke test. It needs no local stack: the test drives a
// deployed preview chosen by PREVIEW_URL. Run: pnpm exec playwright test -c e2e-card-preview/playwright.config.ts
export default defineConfig({
  testDir: ".",
  testMatch: /card-preview\.spec\.ts/,
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  reporter: [["list"]],
  outputDir: process.env.PW_OUTPUT_DIR ?? "./card-preview-out/pw",
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 900 },
    // Set PW_CHROMIUM_PATH to a Chromium binary when the installed browsers do not match this
    // Playwright version, for example ~/.cache/ms-playwright/chromium-1148/chrome-linux/chrome.
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
})
