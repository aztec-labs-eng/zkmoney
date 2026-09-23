import { configDefaults, defineConfig } from "vitest/config"
import DurationShardSequencer from "./test/setup/durationShards.js"

// Environment-backed sdk tests. `.sandbox.test.ts` needs the Aztec sandbox on :8080 and anvil on
// :8545; `.live.test.ts` reads a live network. CI splits the sandbox inventory across runners with
// `--shard`, balanced by the measured seconds in test/setup/sandbox-durations.json, and uses
// `--exclude` for what runs elsewhere: test/fpc (the FPC job), test/migration
// (run-migration-tests.sh) and every `.live` file (manual only). Files run one at a time, because
// alpha_paylink_deposit recompiles paylink_email sources while it runs; files with no shared state
// run side by side under vitest.sandbox.parallel.config.ts instead.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    reporters: ["verbose"],
    include: ["test/**/*.sandbox.test.ts", "scripts/**/*.sandbox.test.ts", "**/*.live.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      // Never run in CI before the suffix existed, so not known green. Promote after one green run.
      "test/handshake/nonInteractiveHandshake.sandbox.test.ts",
      "test/migration/portalMigration.sandbox.test.ts",
      "test/oxide/registrationByDeposit.e2e.sandbox.test.ts",
      "test/sandbox/teeSignerApproval.sandbox.test.ts",
      "scripts/getPXEAndNodeData.sandbox.test.ts",
      "scripts/tokenDecimals.sandbox.test.ts",
      // Its first sandbox run loses the initial L1→L2 deposit before store_deposit; keep the
      // environment classification, but do not make an unrelated CI cleanup claim it is green.
      "test/oxide/goldenTicketRegistration.sandbox.test.ts",
      // Does not compile: `record` is declared twice.
      "test/oxide/registrationByDepositThroughRelayer.live.test.ts",
    ],
    hookTimeout: 9999999,
    testTimeout: 9999999,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
    sequence: { sequencer: DurationShardSequencer },
    server: { deps: { inline: [/@aztec\/accounts/] } },
    onConsoleLog() {
      return process.env.HIDE_CONSOLE_LOGS !== "true"
    },
  },
})
