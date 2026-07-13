import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // The anvil-bound suites have their own configs (vitest.e2e.config.ts,
    // vitest.scripts.config.ts) so the fast store suite stays chain-free; it
    // matches test/**/*.test.ts otherwise.
    exclude: [...configDefaults.exclude, "test/e2e-anvil.test.ts", "test/scripts/**"],
    // Single-file run so the concurrent-reserve test isn't racing other suites
    // for the throwaway Postgres.
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
  },
})
