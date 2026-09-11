import { defineConfig } from "vitest/config"
export default defineConfig({
  test: {
    include: ["test/tls/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
})
