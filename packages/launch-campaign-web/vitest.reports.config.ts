import { createRequire } from "node:module"
import { defineConfig } from "vitest/config"

const backendRequire = createRequire(
  new URL("../backend/zkmoney-api/package.json", import.meta.url),
)

/** Report submission through real zkmoney-api ingest and disposable Docker Postgres. */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.integration.ts"],
    globalSetup: ["../backend/zkmoney-api/test/pg/globalSetup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
  resolve: {
    alias: {
      // Resolve the ingest service's runtime dependencies from its own package.
      "cors": backendRequire.resolve("cors"),
      "dotenv": backendRequire.resolve("dotenv"),
      "pg": backendRequire.resolve("pg"),
      "express": backendRequire.resolve("express"),
      "express-rate-limit": backendRequire.resolve("express-rate-limit"),
      "zod": backendRequire.resolve("zod"),
    },
  },
})
