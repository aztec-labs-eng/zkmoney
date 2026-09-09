import { defineConfig } from "vitest/config"

/** The scan and Gmail lanes. Every dependency is a fake, so this suite needs no Postgres. */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: [
      "test/base64url.test.ts",
      "test/rateBudget.test.ts",
      "test/gmailClient.test.ts",
      "test/scanner.test.ts",
      "test/runner.test.ts",
    ],
  },
})
