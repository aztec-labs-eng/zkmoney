import { defineConfig } from "@playwright/test"
import base from "./playwright.config"

export default defineConfig({
  ...base,
  projects: [
    { name: "preflight", testMatch: /preflight\/.*\.spec\.ts/ },
    { name: "qa", testMatch: /\.qa\.ts$/, dependencies: ["preflight"] },
  ],
})
