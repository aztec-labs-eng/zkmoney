import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    globals: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
