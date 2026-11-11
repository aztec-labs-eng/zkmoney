import { defineConfig } from "vitest/config"
import sandbox from "./vitest.sandbox.config.js"

// The sandbox suites as CI runs them, each in an E2E world of its own (`test/holdings/world.setup.ts`): no
// sandbox, no anvil.
export default defineConfig({
  ...sandbox,
  test: {
    ...sandbox.test,
    setupFiles: ["test/holdings/world.setup.ts"],
  },
})
