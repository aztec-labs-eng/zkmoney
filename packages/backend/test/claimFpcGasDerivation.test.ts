/**
 * Canary for the ClaimFPC whitelist gas derivation. `deriveClaimFpcGasBudgets` carries its own
 * cross-checks and throws on any of: the contract's `CLAIM_FPC_OVERHEAD_GAS` disagreeing with the
 * kernel's metering constants or the measured table; a fixed-shape model (authorize_intents,
 * account_setup, sipa broadcast, the publish_da chunking) not reproducing its measured marginal
 * to the gas; a worst-case spend budget failing to dominate its measured shape. Fails when an
 * aztec bump moves the metering constants, when Noir and TS drift apart, or when the checked-in
 * gas table goes stale — the fix is updating the model / re-measuring (CLAIMFPC_GAS_REPORT=1, sdk
 * fpc suites), never editing numbers. The ladder test pins the modeled spend recursion against
 * the vendored oxide token source so a bumped pin that moves the ladder fails here.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import { claimFpcOverheadGas, meterClaimFpcOverheadGas } from "@obsidion/sdk"
import { deriveClaimFpcGasBudgets } from "../src/claimFpcConfig.js"
import { SPEND_LADDER } from "../src/claimFpcGasModel.js"

const OXIDE_TOKEN_MAIN = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../vendor/oxide/noir-projects/oxide_token_contract/src/main.nr",
)

describe("ClaimFPC gas derivation", () => {
  it("charges the overhead the metering constants derive", () => {
    expect(claimFpcOverheadGas()).toEqual(meterClaimFpcOverheadGas())
  })

  it("derives budgets with every model-vs-measured cross-check passing", () => {
    const budgets = deriveClaimFpcGasBudgets()
    for (const [name, gas] of Object.entries(budgets)) {
      expect(gas.daGas, `${name}.daGas`).toBeGreaterThanOrEqual(0)
      expect(gas.l2Gas, `${name}.l2Gas`).toBeGreaterThan(0)
    }
    // The base dominates every fixed marginal by construction (it carries the protocol's per-tx gas).
    expect(budgets.base.l2Gas).toBeGreaterThan(budgets.mAuth.l2Gas)
    // Worst-case spend budgets sit strictly above the fixed marginals.
    expect(budgets.mTransfer.l2Gas).toBeGreaterThan(budgets.mSetup.l2Gas)
  })

  it("mirrors the vendored oxide token's spend ladder", () => {
    const src = readFileSync(OXIDE_TOKEN_MAIN, "utf8")
    const noirGlobal = (name: string): number => {
      const match = new RegExp(`global ${name}: u32 = (\\d+);`).exec(src)
      if (!match) throw new Error(`global ${name} not found in ${OXIDE_TOKEN_MAIN}`)
      return Number(match[1])
    }
    expect(SPEND_LADDER.initialNotes).toBe(noirGlobal("INITIAL_TRANSFER_CALL_MAX_NOTES"))
    expect(SPEND_LADDER.recursiveNotes).toBe(noirGlobal("RECURSIVE_TRANSFER_CALL_MAX_NOTES"))
    expect(SPEND_LADDER.initialDeposits).toBe(noirGlobal("INITIAL_TRANSFER_CALL_MAX_DEPOSITS"))
    expect(SPEND_LADDER.recursiveDeposits).toBe(noirGlobal("RECURSIVE_TRANSFER_CALL_MAX_DEPOSITS"))
  })
})
