import { defineConfig, mergeConfig } from "vitest/config"
import e2e from "./vitest.config.js"

// The inter-rollup migration suite: every source in packages/migration-lib/migration/sources.json migrates to this
// checkout.
export default mergeConfig(
  e2e,
  defineConfig({
    test: {
      include: ["src/**/*.migration.ts"],
      testTimeout: 2_400_000,
      hookTimeout: 2_400_000,
    },
  }),
)
