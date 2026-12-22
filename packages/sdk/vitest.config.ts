import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    globals: true,
    environment: "node",
    reporters: ["verbose"],
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      "**/*.sandbox.test.ts",
      "**/*.live.test.ts",
      "**/*.relayer.test.ts",
      "test/testnet/**",
    ],
    setupFiles: ["test/setup/noNetwork.ts"],
    hookTimeout: 10_000,
    testTimeout: 10_000,
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
    onConsoleLog() {
      return process.env.HIDE_CONSOLE_LOGS !== "true"
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.d.ts", "src/test.ts"],
    },
  },
})
