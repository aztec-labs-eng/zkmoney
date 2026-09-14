import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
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
    include: ["test/integration/reportButton.integration.tsx"],
    globalSetup: ["../backend/zkmoney-api/test/pg/globalSetup.ts"],
    testTimeout: 30_000,
    fileParallelism: false,
  },
  resolve: {
    alias: {
      ...base.resolve?.alias,
      // Vitest resolves these cross-package backend imports from the wallet root (ERR_LOAD_URL for pg).
      "pg": backendRequire.resolve("pg"),
      "express": backendRequire.resolve("express"),
      "express-rate-limit": backendRequire.resolve("express-rate-limit"),
      "zod": backendRequire.resolve("zod"),
      "@obsidion/service-runtime/logging": fileURLToPath(
        new URL("../service-runtime/src/logging/index.ts", import.meta.url),
      ),
    },
  },
})
