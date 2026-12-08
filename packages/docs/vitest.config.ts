import { defineConfig } from "vitest/config"

export default defineConfig({
  // The network src/sitePlugin.ts defines for a build outside production.
  define: { __ENCLAVE_NETWORK__: JSON.stringify("testnet") },
  test: { include: ["test/**/*.test.ts"] },
})
