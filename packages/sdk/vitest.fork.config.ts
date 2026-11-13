import { defineConfig } from "vitest/config"
import base from "./vitest.config"

// Mainnet-fork suite: run after `pnpm sandbox:up` on a fork with its spot assets listed. Each file
// fails with "not a fork" on a plain anvil.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["test/sandbox/**/*.fork.test.ts"],
    exclude: [],
    // The stack is reached over loopback, but the canonical no-network guard stays off here.
    setupFiles: [],
    hookTimeout: 600_000,
    testTimeout: 1_800_000,
  },
})
