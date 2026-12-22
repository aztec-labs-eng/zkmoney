import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    globals: true,
    environment: "node",
    include: ["bench/**/*.bench.ts"],
    testTimeout: 3_600_000,
    pool: "forks",
    maxWorkers: 1,
  },
})
