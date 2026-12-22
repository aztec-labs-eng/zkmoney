import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    environment: "node",
    include: ["src/**/*.anvil.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})
