/**
 * CLI for the offline paylink codegen chain: zkJWT vkey refresh → paylink compile → class-id
 * snapshot regen in @obsidion/core/constants. Run when the paylink Noir source (or the zkJWT
 * circuit) changes:
 *
 *   cd packages/backend && pnpm recompile:paylinks
 *
 * No wallet, PXE, or on-chain transactions. Checks C/D in check-paylink-freshness.ts enforce the
 * output in CI.
 */

import { recompilePaylinks } from "../src/paylinkCodegen.js"

recompilePaylinks().catch((error) => {
  console.error("\n❌ Paylink recompilation failed:", error)
  process.exit(1)
})
