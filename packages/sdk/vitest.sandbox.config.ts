import { configDefaults, defineConfig } from "vitest/config"
import DurationShardSequencer from "./test/setup/durationShards.js"

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    globals: true,
    environment: "node",
    reporters: ["verbose"],
    include: ["test/**/*.sandbox.test.ts", "**/*.live.test.ts"],
    exclude: [...configDefaults.exclude, "test/oxide/goldenTicketRegistration.sandbox.test.ts"],
    hookTimeout: 9999999,
    testTimeout: 9999999,
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    sequence: { sequencer: DurationShardSequencer },
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
    onConsoleLog() {
      return process.env.HIDE_CONSOLE_LOGS !== "true"
    },
  },
})
