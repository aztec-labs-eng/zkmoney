import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.pg.test.ts"],
    fileParallelism: false,
    globalSetup: ["test/crsSetup.ts", "test/globalSetup.ts"],
  },
})
