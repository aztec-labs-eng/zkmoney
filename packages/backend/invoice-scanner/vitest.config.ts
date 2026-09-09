import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // One file at a time: the suites share one throwaway Postgres and truncate between cases.
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
  },
})
