import { defineConfig } from "vitest/config"

/**
 * The sandbox-free tests owned by the backend package. Nested service packages have their own
 * configs and canonical test commands; test/fpc has a dedicated sandbox-backed command.
 */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fpc/**"],
    environment: "node",
  },
})
