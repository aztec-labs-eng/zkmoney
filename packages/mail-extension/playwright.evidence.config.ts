import { defineConfig } from "@playwright/test"
export default defineConfig({
  testDir: "./test",
  testMatch: "evidence-browser.spec.ts",
  workers: 1,
  use: {
    headless: true,
    baseURL: "http://127.0.0.1:4179",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command:
      "pnpm exec vite preview --config vite.evidence.config.ts --host 127.0.0.1 --port 4179 --strictPort",
    url: "http://127.0.0.1:4179",
    reuseExistingServer: false,
    timeout: 30_000,
  },
})
