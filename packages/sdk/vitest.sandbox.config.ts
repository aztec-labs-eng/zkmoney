import { defineConfig } from "vitest/config"
import DurationShardSequencer from "./test/setup/durationShards.js"

// Environment-backed sdk tests. `.sandbox.test.ts` needs the Aztec sandbox on :8080 and anvil on
// :8545; `.live.test.ts` reads a live network. CI splits the sandbox inventory across runners with
// `--shard`, balanced by the measured seconds in test/setup/sandbox-durations.json, and uses
// `--exclude` for what runs elsewhere or not at all: test/fpc (the FPC job), every `.live` file
// (manual only), and the OIDC key registry suite (not run in CI). Files run
// one at a time here; CI runs them side by side under vitest.sandbox.parallel.config.ts.
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    globals: true,
    environment: "node",
    reporters: ["verbose"],
    include: ["test/**/*.sandbox.test.ts", "**/*.live.test.ts"],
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
