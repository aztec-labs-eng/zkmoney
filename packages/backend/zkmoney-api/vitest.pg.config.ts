import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.pg.test.ts"],
    // The provisioner's own suites run psql, so only in an isolated container of their own (vitest.provisioner.config.ts).
    exclude: [
      "test/db/provision.pg.test.ts",
      "test/db/readerCredential.pg.test.ts",
      "**/node_modules/**",
    ],
    globalSetup: ["test/support/globalSetup.ts"],
    // The suite shares one database; files must not interleave truncates.
    fileParallelism: false,
    testTimeout: 30_000,
  },
})
