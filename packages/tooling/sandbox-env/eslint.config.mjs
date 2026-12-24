import { migrated } from "@obsidion/lint-config"

const VAULTS = [
  "scripts/lib/{etherplan,holdingFeatures,sandboxHoldings,sandboxMultiStep,sandboxWeth}.ts",
  "scripts/sandboxVaultKnobs.ts",
  "test/sandboxHoldings.test.ts",
  "test/sandboxWeth.test.ts",
]
const RELAY = ["scripts/lib/sandboxRelay.ts", "test/relay.sandbox.test.ts"]

// The in-process E2E world, the vault holdings' deploy and aztec-relay's: the base rules, no swallowed
// errors and no module mocks. The holdings CLI runs the wallet's engine, so its sources take the
// engine's rules.
export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["scripts/holdings/**/*.ts"],
  tests: ["scripts/e2e-world/**/*.{ts,mjs}", "test/holdings/**/*.ts", ...VAULTS, ...RELAY],
})
