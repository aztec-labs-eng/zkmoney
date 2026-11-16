import { configDefaults, defineConfig } from "vitest/config"
import sandbox from "./vitest.sandbox.config.js"

// The sandbox suites as CI runs them, each in an E2E world (`test/holdings/world.setup.ts`): no
// sandbox, no anvil. A world deploys no vault holding, so the vault suite runs on the sandbox only.
export default defineConfig({
  ...sandbox,
  test: {
    ...sandbox.test,
    exclude: [...configDefaults.exclude, "test/holdings/vaultMoves.sandbox.test.ts"],
    setupFiles: ["test/holdings/world.setup.ts"],
  },
})
