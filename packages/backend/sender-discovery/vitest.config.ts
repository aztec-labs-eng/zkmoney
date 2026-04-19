import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ["test/globalSetup.ts"],
    // Serialize test files — DB-backed suites share a single Postgres
    // instance (and the app's singleton `pool` from src/db/index.ts), so
    // concurrent file execution produces races on `truncateAll` and
    // inflight inserts. Individual tests within a file still run serially
    // by default and can share state via beforeEach cleanup.
    fileParallelism: false,
  },
})
