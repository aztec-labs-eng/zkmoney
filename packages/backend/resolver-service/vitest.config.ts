import { defineConfig } from "vitest/config"

// The Postgres and Redis legs skip themselves unless OXIDE_TEST_PG_URL and OXIDE_TEST_REDIS_URL are set (README).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 120_000,
  },
})
