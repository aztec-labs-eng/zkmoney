import { createRequire } from "node:module"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.light.test.ts"],
    environment: "node",
    env: { NODE_BACKEND: "js" },
    globals: true,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    setupFiles: [
      createRequire(import.meta.url).resolve("@oxide/end-to-end/dest/src/test_utils/l1_fee_env.js"),
    ],
  },
})
