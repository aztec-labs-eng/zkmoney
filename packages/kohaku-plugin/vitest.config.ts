import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 60_000,
    // @kohaku-eth/plugins ships extensionless ESM imports, which Node cannot load; Vite resolves them.
    server: { deps: { inline: [/@kohaku-eth\//] } },
  },
})
