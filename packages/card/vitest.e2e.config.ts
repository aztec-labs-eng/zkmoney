import { defineConfig } from "vitest/config"

// The wallet-driven e2e run. `e2e/drive.ts` starts it against the Card System stack (STACK_JSON).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["e2e/**/*.e2e.test.ts"],
    environment: "node",
    testTimeout: 40 * 60_000,
    hookTimeout: 10 * 60_000,
    pool: "forks",
    fileParallelism: false,
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
})
