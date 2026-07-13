import { defineConfig } from "vitest/config"

// The operator-script suite (deploy-erc4337-stack / fund-operator / verify-bootstrap). Like the e2e
// suite it stands its stack up on an external anvil at ANVIL_RPC_URL (default 127.0.0.1:8545, needs
// `anvil --odyssey` for the P-256 precompile) but touches no Postgres, so it needs no globalSetup.
// Kept out of the default `test:ts` run.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    include: ["test/scripts/**/*.test.ts"],
    fileParallelism: false,
  },
})
