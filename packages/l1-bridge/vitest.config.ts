import { defineConfig } from "vitest/config";

// Coverage gate (plan §E.3): every touched package must report >=80% line +
// branch coverage. Thresholds are enforced — `--coverage` builds fail when
// undercut, so adding code without tests is caught at the gate.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 60_000,
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.t.sol"],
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
