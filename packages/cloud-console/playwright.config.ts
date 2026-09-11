import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "./test",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5440",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: { command: "pnpm preview", url: "http://127.0.0.1:5440", reuseExistingServer: false },
})
