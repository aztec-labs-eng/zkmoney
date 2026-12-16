import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  // The e2e run has its own config (vitest.e2e.config.ts) and needs a network.
  test: { include: ["test/**/*.test.ts"] },
})
