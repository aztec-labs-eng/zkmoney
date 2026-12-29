import path from "path"
import { defineConfig } from "vitest/config"

// L1 tests, each on a chain of its own in this process (@obsidion/l1-sim). They run in node, not
// the unit config's jsdom with its browser polyfills, which is why the unit config excludes them.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { src: path.resolve(__dirname, "./src") },
  },
  ssr: { resolve: { conditions: ["source"] } },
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
