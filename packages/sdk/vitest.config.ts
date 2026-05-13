import { defineConfig } from "vitest/config"

// Coverage gate (plan §E.3).
//
// The SDK's substantive tests live under `test/` and require a running Aztec
// sandbox (TokenBridgeService, PaylinkService, ObsidionWallet — all spin up
// PXE and execute real contract calls). Those are not part of the default
// `pnpm test` run; they need infra. The `scripts/` directory holds the
// sandbox-free unit tests (selector parity, hash helpers, etc.).
//
// Two consequences:
//   1. Coverage measured from `pnpm test:coverage` (sandbox-free) is
//      naturally low — most of `src/` is sandbox-gated.
//   2. The plan's 80% target is meaningful only when sandbox-driven runs
//      contribute to the metric, which is a follow-up (CI sandbox harness).
//
// We wire the gate infrastructure here so `--coverage` works and produces a
// report, but don't enforce thresholds yet. Bump these in lockstep with
// either adding sandbox-driven coverage to CI or adding more sandbox-free
// unit coverage.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.d.ts",
        "src/test.ts",
      ],
      // No `thresholds` block — see comment above. The plan's 80% target
      // is tracked as a Phase E follow-up.
    },
  },
})
