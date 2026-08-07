import { defineConfig } from "vitest/config"

// The onboarding load harness: drives concurrent onboardings through the real gated routes against
// a loopback Pimlico and the throwaway Postgres from globalSetup. Opt-in (`pnpm test:load`) and
// never part of the default run — its files are `*.load.ts`, which `vitest.config.ts` does not
// match. `envGuard.setup.ts` occupies the sensitive env names before any module loads, so a local
// `.env` cannot reach a live key.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    include: ["test/load/**/*.load.ts"],
    fileParallelism: false,
    globalSetup: ["test/globalSetup.ts"],
    setupFiles: ["test/load/envGuard.setup.ts"],
  },
})
