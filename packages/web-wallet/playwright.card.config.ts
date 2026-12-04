import { defineConfig } from "@playwright/test"
import base from "./playwright.config"
import { RECORDING_VIEWPORT } from "./e2e/card/steps"

// The card recordings (`e2e/card/*.rec.ts`, e2e/card/README.md): every flow at phone size with a video, against a
// wallet that already runs on the card sandbox (`SANDBOX_CARD=1 pnpm sandbox:up`). Only this config collects them.
// CARD_RECORDING_ORIGIN names that wallet; it must be built with the e2e flags (`e2eBuildEnv`), which the virtual
// passkey authenticator needs.
export default defineConfig({
  ...base,
  projects: [
    { name: "preflight", testMatch: /preflight\/.*\.spec\.ts/ },
    { name: "card", testMatch: /card\/.*\.rec\.ts$/, dependencies: ["preflight"] },
  ],
  webServer: undefined,
  use: {
    ...base.use,
    baseURL: process.env.CARD_RECORDING_ORIGIN ?? "http://localhost:5180",
    viewport: RECORDING_VIEWPORT,
    video: { mode: "on", size: RECORDING_VIEWPORT },
  },
})
