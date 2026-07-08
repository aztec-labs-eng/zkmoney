import { defineConfig } from "vitest/config"

// The local-anvil e2e suite: proves the service against a real etched Registry +
// EntryPoint that it stands up itself. Needs an external anvil at
// ANVIL_RPC_URL (default 127.0.0.1:8545) plus the throwaway Postgres from
// globalSetup. Kept out of the default run so `test:ts` stays chain-free.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    include: ["test/e2e-anvil.test.ts"],
    fileParallelism: false,
    setupFiles: ["test/setup.ts"],
    globalSetup: ["test/globalSetup.ts"],
  },
})
