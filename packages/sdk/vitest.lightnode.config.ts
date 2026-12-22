import { defineConfig } from "vitest/config"
import parallel from "./vitest.sandbox.parallel.config.js"

export default defineConfig({
  ...parallel,
  test: {
    ...parallel.test,
    globalSetup: ["test/lightnode/snapshot-dir.ts"],
    setupFiles: ["test/lightnode/setup.ts"],
    env: { ...parallel.test?.env, LIGHT_NODE: "1" },
  },
})
