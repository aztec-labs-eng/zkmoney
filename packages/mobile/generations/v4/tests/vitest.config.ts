import { createRequire } from "node:module"
import { defineConfig } from "vitest/config"

// v4-exit-deposit-units.test.ts imports sdk-mobile-v4's exitRuntime.js, which lives outside
// this install: its bare @oxide / @aztec / @obsidion/contracts / viem imports don't
// resolve from its own directory (on device that's Metro's generationV4Resolver job). Resolve
// them as if from here — i.e. against the snapshot's node_modules, the same realm the rest of
// these tests use. ALL of @aztec/ is aliased, not just the subpackages exitRuntime needs to
// exist: vi.mock only intercepts an import whose resolved id matches the mock's, so the test's
// @aztec/aztec.js/node fake must resolve identically from the test AND from exitRuntime —
// which importer-relative resolution does not guarantee (it flips with whichever mobile
// workspace node_modules happen to exist, e.g. on a CI runner that never installs them).
const requireFromTests = createRequire(import.meta.url)
const V4_REALM = /^((?:@oxide\/|@aztec\/|@obsidion\/contracts|viem).*)$/

// The frozen-v4 migration phases run here, against the demoted v4 rollup
// (:8080) of the dual-rollup harness. They resolve the v4 Aztec stack from the
// snapshot install (../node_modules) — never the shared v5 workspace copies.
// Env-gated (MIGRATION_ASSERTED_SEED / MIGRATION_EXIT) and slow; not part of a
// default `pnpm test`. Driven by ../../../../sdk/test/migration/run-migration-tests.sh.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: V4_REALM,
        replacement: "$1",
        customResolver: (id: string) => {
          try {
            return requireFromTests.resolve(id)
          } catch {
            return null
          }
        },
      },
      {
        // Not on the v4 sdk snapshot's exports map; exitRuntime.js reaches it by deep path.
        find: "@obsidion/sdk-impl-v4/dist/",
        replacement: new URL("../sdk/dist/", import.meta.url).pathname,
      },
    ],
  },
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
