import { defineConfig } from "vitest/config"

// The frozen-v4 migration phases run here, against the demoted v4 rollup
// (:8080) of the dual-rollup harness. They resolve the v4 Aztec stack from the
// snapshot install (../node_modules) — never the shared v5 workspace copies.
// Env-gated (MIGRATION_ASSERTED_SEED / MIGRATION_EXIT) and slow; not part of a
// default `pnpm test`. Driven by ../../../../sdk/test/migration/run-migration-tests.sh.
export default defineConfig({
  test: {
    include: ["**/*.test.ts"],
    testTimeout: 30 * 60 * 1000,
    hookTimeout: 30 * 60 * 1000,
    pool: "forks",
    // Inline the v4 packages that import .json without an import attribute —
    // vitest transforms them (adding the attribute); Node's strict ESM loader
    // would otherwise reject them when externalized (e.g.
    // @aztec/accounts/artifacts/SimulatedSchnorrAccount.json). Mirrors the sdk's
    // own vitest config.
    server: {
      deps: {
        inline: [/@zkpassport\/utils/, /@aztec\/accounts/],
      },
    },
  },
})
