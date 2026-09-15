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
    ],
    exclude: [],
    hookTimeout: 600_000,
    testTimeout: 600_000,
  },
})
