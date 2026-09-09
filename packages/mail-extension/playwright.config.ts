import { defineConfig } from "@playwright/test"

/**
 * Browser proving runs, which is the only place the numbers mean anything: the 1.8M gate ceiling
 * the tree exists to stay under is the wasm32 address space, not a property of the machine.
 *
 * One worker, and no retries. Two proofs in flight would share the thread pool and the address
 * space, and peak memory is the measurement.
 */
export default defineConfig({
  testDir: "test/browser",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45 * 60_000,
  reporter: [["list"]],
  use: { trace: "off", video: "off" },
})
