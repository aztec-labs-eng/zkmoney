import { defineConfig } from "vitest/config"

/**
 * The sandbox-free backend tests: everything under test/ except test/fpc/, whose deploy-helper
 * suites need a running sandbox (`pnpm test:fpc`, its own config). src/ tests are excluded —
 * `checkPaylinkFreshness` has its own workflow, which supplies the network access it needs.
 */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fpc/**"],
    environment: "node",
  },
})
