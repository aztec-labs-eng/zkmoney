import { defineConfig } from "vitest/config"
import relayer from "./vitest.relayer.config"

export default defineConfig({
  ...relayer,
  test: { ...relayer.test, include: ["test/sandbox/vaultSwap.relayer.test.ts"] },
})
