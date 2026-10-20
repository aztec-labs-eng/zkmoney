import { defineConfig } from "vitest/config"
import base from "./vitest.config"

// Opt-in: talks to the XMTP dev network, so it is not part of `pnpm test`.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    environment: "node",
    include: ["test/**/*.xmtp.e2e.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
})
