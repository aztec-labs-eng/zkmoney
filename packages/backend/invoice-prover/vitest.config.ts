import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // The suites replace globalThis.fetch to answer the corpus's DNS lookups; one file at a time
    // so a stub from one suite cannot be live inside another.
    fileParallelism: false,
  },
})
