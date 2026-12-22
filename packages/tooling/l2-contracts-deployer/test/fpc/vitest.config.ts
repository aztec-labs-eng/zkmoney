import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/fpc/**/*.test.ts"],
    globals: true,
    environment: "node",
    testTimeout: 300000,
    hookTimeout: 300000,
    teardownTimeout: 300000,
        pool: "forks",
        maxWorkers: 1,
        fileParallelism: false,
        server: {
          deps: {
            inline: [/@aztec-labs\/accounts/],
          },
        },
 
  },
})
