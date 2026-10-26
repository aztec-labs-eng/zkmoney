import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Invoked as `vitest run --config test/fpc/vitest.config.ts` from the package root; vitest
    // roots globs at the cwd, not this file's directory, so collection must be scoped here or
    // the run sweeps every package test.
    include: ["test/fpc/**/*.test.ts"],
    globals: true,
    environment: "node",
    testTimeout: 300000, // 5 minutes for integration tests
    hookTimeout: 300000,
    teardownTimeout: 300000,
        // Run tests sequentially
        pool: "forks",
        poolOptions: {
          forks: {
            singleFork: true,
          },
        },
        fileParallelism: false,
        server: {
          deps: {
            inline: [/@aztec-labs\/accounts/],
          },
        },
 
  },
})
