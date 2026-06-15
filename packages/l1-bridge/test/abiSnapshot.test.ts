/**
 * TEEPortal constructor ABI drift sentinel.
 *
 * `packages/l1-bridge/src/deploy.ts` builds an untyped `aztecStruct`
 * literal and passes it positionally to viem's `deployContract`. If oxide
 * renames a constructor parameter or reorders the `AztecWiring` tuple
 * fields, TypeScript will NOT catch it — the deploy would silently encode
 * the wrong value at the wrong slot and the portal would be misconfigured.
 *
 * This test pins the constructor input tuple shape that `deploy.ts`
 * targets. A vendor bump that changes the upstream constructor surface
 * will fail this snapshot, surfacing the diff before testnet smoke.
 *
 * Legitimate upstream constructor changes require updating BOTH
 * `deploy.ts` and the pinned expected shape in this test in the same PR —
 * the gate exists so the diff surfaces, not to block.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const TEE_PORTAL_ABI_PATH = resolve(
  HERE,
  "..",
  "..",
  "..",
  "vendor",
  "oxide",
  "l1-contracts",
  "out",
  "TEEPortal.sol",
  "TEEPortal.json",
)

/** Pinned expected constructor shape — must match what `deployBridgeContracts`
 *  positionally supplies in `deploy.ts`. Update in the same PR as any upstream
 *  rename or reorder. */
const EXPECTED_CONSTRUCTOR_INPUTS: Array<{
  name: string
  type: string
  components?: Array<{ name: string; type: string }>
}> = [
  { name: "_owner", type: "address" },
  { name: "_pool", type: "address" },
  { name: "_certManager", type: "address" },
  { name: "_nitroValidator", type: "address" },
  { name: "_underlying", type: "address" },
  {
    name: "_aztec",
    type: "tuple",
    components: [
      { name: "inbox", type: "address" },
      { name: "outbox", type: "address" },
      { name: "rollup", type: "address" },
      { name: "registry", type: "address" },
      { name: "frozenNotesRefundVerifier", type: "address" },
      { name: "frozenDepositRefundVerifier", type: "address" },
      { name: "unprocessedDepositRefundVerifier", type: "address" },
      { name: "rollupVersion", type: "uint256" },
    ],
  },
  { name: "_rate", type: "uint256" },
  { name: "_globalLimit", type: "uint256" },
  { name: "_txLimit", type: "uint256" },
]

describe("TEEPortal constructor ABI", () => {
  it("matches deploy.ts's aztecStruct field order + names", () => {
    const json = JSON.parse(readFileSync(TEE_PORTAL_ABI_PATH, "utf8")) as {
      abi: Array<{ type: string; inputs?: unknown[] }>
    }
    const constructorEntry = json.abi.find((e) => e.type === "constructor")
    expect(constructorEntry, "TEEPortal ABI missing a constructor entry").toBeDefined()

    type AbiInput = { name: string; type: string; components?: AbiInput[] }
    const actualInputs = constructorEntry!.inputs as AbiInput[]

    const normalize = (inputs: AbiInput[]) =>
      inputs.map((i) => ({
        name: i.name,
        type: i.type,
        components: i.components
          ? i.components.map((c) => ({ name: c.name, type: c.type }))
          : undefined,
      }))

    expect(normalize(actualInputs)).toEqual(EXPECTED_CONSTRUCTOR_INPUTS)
  })
})
