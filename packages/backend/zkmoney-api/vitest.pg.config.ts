import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.pg.test.ts"],
    globalSetup: ["test/support/globalSetup.ts"],
    // The suite shares one database; files must not interleave truncates.
    fileParallelism: false,
    testTimeout: 30_000,
  },
})
