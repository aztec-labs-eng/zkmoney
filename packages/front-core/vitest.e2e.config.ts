import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    environment: "node",
    globals: true,
    pool: "forks",
    maxWorkers: 1,
    testTimeout: 900_000,
    hookTimeout: 900_000,
    server: {
      deps: {
        inline: [/@aztec-labs\/accounts/],
      },
    },
  },
})
