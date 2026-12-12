import { defineConfig } from "vitest/config"

// The card flows against a running Card System (zkmoney-card `e2e/src/services_only.ts`). Not part of `pnpm test`:
// it needs CARD_API_URL, ACCOUNT_API_URL and CARD_RAIN_URL.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/card/**/*.e2e.ts"],
    environment: "node",
    pool: "forks",
    maxWorkers: 1,
    testTimeout: 120_000,
  },
})
