import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // The anvil-bound e2e suite has its own config (vitest.e2e.config.ts) so the
    // fast store suite stays chain-free; it matches test/**/*.test.ts otherwise.
    exclude: [...configDefaults.exclude, "test/e2e-anvil.test.ts"],
    // Single-file run so the concurrent-reserve test isn't racing other suites
    // for the throwaway Postgres.
    fileParallelism: false,
    setupFiles: ["test/setup.ts"],
    globalSetup: ["test/globalSetup.ts"],
  },
})
