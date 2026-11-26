import { defineConfig } from "vitest/config"

// The native solver leg runs only with OXIDE_TEST_NOIR_EXECUTE_BINARY_PATH set (src/resolver_circuit/witness.test.ts).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 120_000,
  },
})
