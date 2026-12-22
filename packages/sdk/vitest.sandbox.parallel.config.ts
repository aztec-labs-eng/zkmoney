import { defineConfig, mergeConfig } from "vitest/config"
import sandbox from "./vitest.sandbox.config.js"

export default mergeConfig(
  sandbox,
  defineConfig({
    test: {
      fileParallelism: true,
      maxWorkers: 4,
      globalSetup: ["test/setup/publishSandboxClasses.ts"],
    },
  }),
)
