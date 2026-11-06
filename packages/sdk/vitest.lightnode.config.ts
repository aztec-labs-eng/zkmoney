import { defineConfig } from "vitest/config"
import parallel from "./vitest.sandbox.parallel.config.js"

// The sandbox inventory against an in-process light node and L1 (test/lightnode/setup.ts): no sandbox, no
// anvil. Each file has its own chain, so nothing is published ahead of the workers.
export default defineConfig({
  ...parallel,
  test: {
    ...parallel.test,
    globalSetup: ["test/lightnode/snapshot-dir.ts"],
    setupFiles: ["test/lightnode/setup.ts"],
    // With proving off, the PXE takes the kernels' outputs from its simulator instead of running the kernel circuits.
    env: { ...parallel.test?.env, LIGHT_NODE: "1", PXE_SIMULATED_KERNELS: "1" },
  },
})
