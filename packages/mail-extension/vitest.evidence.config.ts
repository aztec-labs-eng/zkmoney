import { defineConfig } from "vitest/config"
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/evidence*.test.ts"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
  resolve: {
    alias: {
      "@obsidion/front-core/invoice-evidence": new URL(
        "../front-core/src/invoice-evidence/index.ts",
        import.meta.url,
      ).pathname,
      "@obsidion/core/types": new URL("../core/src/types/invoiceEvidence.ts", import.meta.url)
        .pathname,
      "@obsidion/mail-core": new URL("../mail-core/src/index.ts", import.meta.url).pathname,
    },
  },
})
