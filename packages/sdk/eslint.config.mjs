import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: [
    "src/oxide/escrow/skySavings.ts",
    "src/oxide/escrow/skyEscrowBurns.ts",
    "src/services/doubler/*.ts",
    "src/services/redEnvelope/*.ts",
    "src/services/hotPotato/*.ts",
    "src/services/longShot/*.ts",
  ],
  tests: ["test/**/*.ts"],
})
