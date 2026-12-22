import { defineConfig } from "@playwright/test"
import base from "./playwright.config"

export default defineConfig({
  ...base,
  globalSetup: undefined,
  webServer: undefined,
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 16),
  maxFailures: 0,
  projects: [
    { name: "wallet", testIgnore: [/migration\//] },
    { name: "bench", testMatch: /bench\/.*\.bench\.ts/ },
  ],
  use: {
    ...base.use,
    trace: process.env.E2E_RECORD ? "retain-on-failure" : "off",
    video: process.env.E2E_RECORD ? "retain-on-failure" : "off",
    launchOptions: {
      ...base.use?.launchOptions,
      args: [
        ...(base.use?.launchOptions?.args ?? []),
        "--disable-gpu",
        "--num-raster-threads=1",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions",
        "--disable-sync",
        "--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider",
      ],
    },
  },
})
