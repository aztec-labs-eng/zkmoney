import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // Single-file run so the concurrent-reserve test isn't racing other suites
    // for the throwaway Postgres.
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
  },
})
