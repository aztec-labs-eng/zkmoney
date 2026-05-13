import { defineConfig } from "vitest/config"

// Coverage gate (plan §E.3). Thresholds pinned to current measured baseline;
// bump in lockstep with new tests, never lower. Target is 80/80 line+branch.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: [
        "src/**/*.d.ts",
        "src/db/migrations/**",
        "src/index.ts",
      ],
      thresholds: {
        lines: 55,
        branches: 75,
      },
    },
  },
})
