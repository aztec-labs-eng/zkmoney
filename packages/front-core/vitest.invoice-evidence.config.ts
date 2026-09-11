import { defineConfig } from "vitest/config"
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/invoice-evidence/**/*.test.ts"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
  resolve: {
    alias: {
      "@obsidion/core/types": new URL("../core/src/types/invoiceEvidence.ts", import.meta.url)
        .pathname,
      "@obsidion/mail-core": new URL("../mail-core/src/index.ts", import.meta.url).pathname,
    },
  },
})
