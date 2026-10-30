import { createRequire } from "node:module"
import { defineConfig } from "vitest/config"
import base from "./vitest.config"

const backendRequire = createRequire(
  new URL("../backend/zkmoney-api/package.json", import.meta.url),
)

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    environment: "node",
    setupFiles: ["./test/integration/reportSetup.ts"],
    include: ["test/integration/**/*.integration.{ts,tsx}"],
    globalSetup: ["../backend/zkmoney-api/test/support/globalSetup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
  resolve: {
    ...base.resolve,
    alias: {
      ...base.resolve?.alias,
      // Vitest resolves these cross-package backend imports from the wallet root (ERR_LOAD_URL for pg).
      "cors": backendRequire.resolve("cors"),
      "dotenv": backendRequire.resolve("dotenv"),
      "pg": backendRequire.resolve("pg"),
      "express": backendRequire.resolve("express"),
      "express-rate-limit": backendRequire.resolve("express-rate-limit"),
      "zod": backendRequire.resolve("zod"),
    },
  },
})
