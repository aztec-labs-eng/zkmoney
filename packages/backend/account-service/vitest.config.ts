import { configDefaults, defineConfig } from "vitest/config"

// The canonical, environment-free package test. Suites that need the throwaway Docker Postgres
// use the `.pg.test.ts` suffix and run through vitest.pg.config.ts (`pnpm test:pg`).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    globals: true,
    environment: "node",
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.pg.test.ts"],
    globalSetup: ["test/crsSetup.ts"],
  },
})
