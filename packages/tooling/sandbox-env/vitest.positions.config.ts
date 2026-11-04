import { defineConfig } from "vitest/config"

// The positions suites move funds through the running sandbox's relayer; not part of `pnpm test`.
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    include: ["test/positions/**/*.sandbox.test.ts"],
    environment: "node",
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
    testTimeout: 1_800_000,
    hookTimeout: 1_800_000,
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
})
