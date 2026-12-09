import { defineConfig } from "vitest/config"

// Sandbox suite: `*.sandbox.test.ts` runs against the local wallet sandbox (`pnpm sandbox:up`, node on :8080, anvil
// on :8545), and each file names what else it needs. Not part of `pnpm test`.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: {
    include: ["test/**/*.sandbox.test.ts"],
    environment: "node",
    globals: true,
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 900_000,
    hookTimeout: 900_000,
    // Raw-JSON ESM imports inside @aztec-labs/accounts need vite's transform (same as sdk's config).
    // Inlined workspace packages resolve to their source, as `resolve.conditions` asks.
    server: { deps: { inline: [/@aztec-labs\/accounts/, /@obsidion\//] } },
  },
})
