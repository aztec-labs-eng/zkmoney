import { defineConfig } from "vitest/config";

// Coverage gate: this package enforces >=80% line + branch coverage.
// Thresholds are enforced — `--coverage` builds fail when undercut, so adding
// code without tests is caught at the gate.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 60_000,
    include: ["test/**/*.test.ts"],
    // The mobile-fork parity test imports the mobile `@aztec/foundation` fork,
    // whose `@aztec/bb.js` import only loads under the bb.js stub alias. It runs
    // via its own config (`vitest.mobile-parity.config.ts`, script
    // `test:mobile-parity`), not the default (upstream-foundation) suite.
    exclude: ["test/**/*.t.sol", "test/stealth-derivation-parity.mobile.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.d.ts",
        "src/contracts/**", // ABI re-exports — pure type/data
        "src/deploy.ts", // anvil-only deploy helpers
        "src/SweepManager.ts", // exercised by the relayer-side integration tests
      ],
      thresholds: {
        lines: 80,
        branches: 80,
      },
    },
  },
});
