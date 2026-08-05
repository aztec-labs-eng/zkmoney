/**
 * Canary for the ClaimFPC whitelist gas derivation: the overhead the CONTRACT charges
 * (`CLAIM_FPC_OVERHEAD_GAS`, read from its artifact) must equal both what the kernel's metering
 * constants give in TS and what the measured table shows, and every marginal must derive positive.
 * Fails when an aztec bump moves the metering constants, when the Noir global and TS drift apart, or
 * when the checked-in gas table goes stale — the fix is updating the global / re-measuring
 * (CLAIMFPC_GAS_REPORT=1, sdk fpc suites), never editing numbers.
 */
import { describe, expect, it } from "vitest"
import { claimFpcOverheadGas, meterClaimFpcOverheadGas } from "@obsidion/sdk"
import { deriveClaimFpcGasBudgets } from "../src/claimFpcConfig.js"

describe("ClaimFPC gas derivation", () => {
  it("charges the overhead the metering constants derive", () => {
    expect(claimFpcOverheadGas()).toEqual(meterClaimFpcOverheadGas())
  })

  it("derives the verified base and positive marginals from the measured table", () => {
    const budgets = deriveClaimFpcGasBudgets()
    for (const [name, gas] of Object.entries(budgets)) {
      expect(gas.daGas, `${name}.daGas`).toBeGreaterThanOrEqual(0)
      expect(gas.l2Gas, `${name}.l2Gas`).toBeGreaterThan(0)
    }
    // The base dominates every marginal by construction (it carries the protocol's per-tx gas).
    expect(budgets.base.l2Gas).toBeGreaterThan(budgets.mAuth.l2Gas)
  })
})
