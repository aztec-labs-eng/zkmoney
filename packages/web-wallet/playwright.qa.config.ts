import { defineConfig } from "@playwright/test"
import base from "./playwright.config"

// Manual QA flows (`*.qa.ts`) change the stack under other specs; only this config collects them.
export default defineConfig({
  ...base,
  projects: [
    { name: "preflight", testMatch: /preflight\/.*\.spec\.ts/ },
    { name: "qa", testMatch: /\.qa\.ts$/, dependencies: ["preflight"] },
  ],
})
