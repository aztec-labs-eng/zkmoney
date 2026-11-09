import { defineConfig } from "@playwright/test"
import light from "./playwright.light.config"

// The perf samples (perf/flows.perf.ts) one at a time, through scripts/perf.sh.
export default defineConfig({
  ...light,
  testDir: "perf",
  testMatch: /\.perf\.ts$/,
  workers: 1,
  maxFailures: 1,
  // One profiled run (not counted), then PERF_RUNS measured ones.
  repeatEach: Number(process.env.PERF_RUNS ?? 5) + 1,
  projects: [{ name: "perf" }],
})
