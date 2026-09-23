import { defineConfig, mergeConfig } from "vitest/config"
import sandbox from "./vitest.sandbox.config.js"

// Sandbox files that share no on-chain state, run side by side against one sandbox. Each worker
// opens its own PXE store (test/utils/helper.ts).
export default mergeConfig(
  sandbox,
  defineConfig({
    test: {
      fileParallelism: true,
      poolOptions: { forks: { singleFork: false } },
      minWorkers: 1,
      maxWorkers: 4,
      globalSetup: ["test/setup/publishClaimFpcClasses.ts"],
    },
  }),
)
