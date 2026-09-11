import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    // `*.prove.test.ts` proves the invoice tree for real: minutes, and the circuits on disk. Behind
    // `pnpm test:prove`, the same way the extension gates its own.
    exclude: ["**/node_modules/**", ...(process.env.PROVE ? [] : ["**/*.prove.test.ts"])],
    // The suites replace globalThis.fetch to answer the corpus's DNS lookups; one file at a time
    // so a stub from one suite cannot be live inside another.
    fileParallelism: false,
  },
})
