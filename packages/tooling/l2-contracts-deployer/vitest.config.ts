import { defineConfig } from "vitest/config"

/** The sandbox-free tests. test/fpc needs a sandbox and runs through `pnpm test:fpc`. */
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fpc/**"],
    environment: "node",
  },
})
