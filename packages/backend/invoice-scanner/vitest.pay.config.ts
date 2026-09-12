import { defineConfig } from "vitest/config"

/** The payment vocabulary. Pure functions over exact strings, so this suite needs no Postgres. */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["test/pay*.test.ts", "test/handoff.test.ts"],
  },
})
