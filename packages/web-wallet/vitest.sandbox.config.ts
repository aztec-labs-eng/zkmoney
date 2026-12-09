import { defineConfig } from "vitest/config"

// The tests that need the running sandbox with its card services (`SANDBOX_CARD=1 pnpm sandbox:up`)
// and the wallet dev server on 5180. `pnpm test` leaves them out.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.sandbox.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    fileParallelism: false,
  },
})
