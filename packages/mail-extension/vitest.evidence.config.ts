import { defineConfig } from "vitest/config"
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/evidence*.test.ts", "test/invoiceModel*.test.ts"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
})
