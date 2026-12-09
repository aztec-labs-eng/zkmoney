import { defineConfig } from "vitest/config"

// Store and route suites against a throwaway Docker Postgres that globalSetup brings up on a
// dynamic port. Single-file run: the concurrent-reserve test must not race other suites for it.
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
