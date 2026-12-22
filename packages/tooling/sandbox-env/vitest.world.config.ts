import { configDefaults, defineConfig } from "vitest/config"
import sandbox from "./vitest.sandbox.config.js"

export default defineConfig({
  ...sandbox,
  test: {
    ...sandbox.test,
    exclude: [...configDefaults.exclude, "test/holdings/vaultMoves.sandbox.test.ts"],
    setupFiles: ["test/holdings/world.setup.ts"],
  },
})
