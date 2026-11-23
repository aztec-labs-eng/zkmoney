import { migrated } from "@obsidion/lint-config"

const VAULTS = [
  "scripts/lib/{etherplan,holdingFeatures,sandboxHoldings,sandboxMultiStep}.ts",
  "scripts/sandboxVaultKnobs.ts",
  "test/sandboxHoldings.test.ts",
]

// The in-process E2E world, the mock OHTTP relay and the vault holdings' deploy: the base rules, no
// swallowed errors and no module mocks. The holdings CLI runs the wallet's engine, so its sources
// take the engine's rules.
export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["scripts/holdings/**/*.ts"],
  tests: [
    "scripts/e2e-world/**/*.{ts,mjs}",
    "mock-ohttp-relay/**/*.ts",
    "test/holdings/**/*.ts",
    ...VAULTS,
  ],
})
