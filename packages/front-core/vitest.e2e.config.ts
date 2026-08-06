import { defineConfig } from "vitest/config"

// Sandbox-driven reorg e2e — real node, real anvil rollbacks. Not part of `pnpm test`
// (needs `aztec start --local-network`); run via `pnpm test:e2e:reorg`.
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    environment: "node",
    globals: true,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    // A single leg can span a checkpoint wait, the node's ~2min reorg-detection lag
    // (REORG_DETECT_MS), and a re-confirm wait.
    testTimeout: 900_000,
    hookTimeout: 900_000,
    // Raw-JSON ESM imports inside @aztec/accounts need vite's transform (same as sdk's config).
    server: {
      deps: {
        inline: [/@aztec\/accounts/],
      },
    },
  },
})
