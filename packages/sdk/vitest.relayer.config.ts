import { defineConfig } from "vitest/config"
import base from "./vitest.config"

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "test/sandbox/forwardingTable.relayer.test.ts",
      "test/sandbox/vaultMoves.relayer.test.ts",
      "test/sandbox/vaultSwap.relayer.test.ts",
    ],
    exclude: [],
    setupFiles: [],
    hookTimeout: 600_000,
    testTimeout: 600_000,
  },
})
