import { defineConfig } from "vitest/config"
import base from "./vitest.config"

// Full-stack suite: run after sandbox:up, not on SDK jobs with only an Aztec node.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "test/sandbox/paylinkSwap.relayer.test.ts",
      "test/sandbox/paylinkEmailSwap.relayer.test.ts",
      "test/sandbox/skySavings.relayer.test.ts",
      "test/sandbox/forwardingTable.relayer.test.ts",
      "test/sandbox/vaultMoves.relayer.test.ts",
      "test/sandbox/vaultSwap.relayer.test.ts",
      "test/sandbox/stablecoinWithdrawal.relayer.test.ts",
    ],
    exclude: [],
    // The shared stack is reached over loopback, but the canonical no-network guard stays off here.
    setupFiles: [],
    hookTimeout: 600_000,
    testTimeout: 600_000,
  },
})
