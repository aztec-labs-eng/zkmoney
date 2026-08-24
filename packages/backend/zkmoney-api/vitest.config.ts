import { defineConfig } from "vitest/config"

// test/pg/ needs a throwaway Docker Postgres; it runs via vitest.pg.config.ts (`pnpm test:pg`,
// wired into ci-postgres.yml) so the default suite stays hermetic.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/pg/**", "**/node_modules/**"],
  },
})
