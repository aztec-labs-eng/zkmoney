import { defineConfig } from "vitest/config"

// The local-anvil e2e suite: drives the registration-fee claim server's domain-sign flow end to
// end against a throwaway Postgres and a local anvil. The domain signer reads anvil's block clock
// for NameClaim deadlines (DomainService.chainNow), so the run needs an anvil at ANVIL_RPC_URL
// (default 127.0.0.1:8545) plus the Postgres from globalSetup. Kept out of the default run so
// `test:ts` stays chain-free.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    include: ["test/e2e-anvil.test.ts"],
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
  },
})
