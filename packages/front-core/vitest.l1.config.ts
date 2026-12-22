import path from "path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { src: path.resolve(__dirname, "./src") },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.l1.test.ts"],
    hookTimeout: 300_000,
    testTimeout: 300_000,
    fileParallelism: false,
    pool: "forks",
    maxWorkers: 1,
  },
})
