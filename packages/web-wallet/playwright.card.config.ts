import { defineConfig, devices } from "@playwright/test"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import base from "./playwright.config"
import { RECORDING_VIEWPORT } from "./e2e/card/steps"

// The card recordings (`e2e/card/*.rec.ts`, e2e/card/README.md): every flow on a phone with a video, against the card
// sandbox (`SANDBOX_CARD=1 pnpm sandbox:up`). Only this config collects them.
//
// The recorder starts a wallet dev server of its own, with the e2e flags (`e2eBuildEnv`) that the virtual passkey
// authenticator needs, on CARD_RECORDING_PORT, and Playwright stops it at the end. CARD_RECORDING_ORIGIN names a
// wallet that already runs with those flags instead.
const PORT = Number(process.env.CARD_RECORDING_PORT ?? 5182)
const ORIGIN = process.env.CARD_RECORDING_ORIGIN

// A Chromium phone (the virtual authenticator needs CDP): a mobile user agent, touch, and the recording size. The
// video has 402 x 879 pixels at any scale factor; the Pixel's 2.625 renders the page at 7 times the pixels.
const phone = {
  ...devices["Pixel 7"],
  viewport: RECORDING_VIEWPORT,
  screen: RECORDING_VIEWPORT,
  deviceScaleFactor: 1,
}

export default defineConfig({
  ...base,
  projects: [
    { name: "preflight", testMatch: /preflight\/.*\.spec\.ts/ },
    { name: "card", testMatch: /card\/.*\.rec\.ts$/, dependencies: ["preflight"], use: phone },
  ],
  webServer: ORIGIN
    ? undefined
    : {
        command: `pnpm dev --port ${PORT} --strictPort --host 127.0.0.1`,
        env: {
          ...e2eBuildEnv,
          ENCLAVE_TARGET: process.env.ENCLAVE_TARGET ?? "http://localhost:5071",
          RESOLVER_TARGET: process.env.RESOLVER_TARGET ?? "http://localhost:5070",
        },
        url: `http://127.0.0.1:${PORT}/`,
        timeout: 180_000,
        reuseExistingServer: false,
      },
  use: {
    ...base.use,
    baseURL: ORIGIN ?? `http://localhost:${PORT}`,
    video: { mode: "on", size: RECORDING_VIEWPORT },
  },
})
