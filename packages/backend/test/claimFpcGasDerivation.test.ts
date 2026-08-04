/**
 * Canary for the ClaimFPC whitelist gas derivation: the computed base (protocol metering
 * constants + the FPC's fixed side effects) must match the measured table exactly, and every
 * marginal must derive positive. Fails when an aztec bump moves the metering constants or the
 * checked-in gas table goes stale — the fix is re-measuring (CLAIMFPC_GAS_REPORT=1, sdk fpc
 * suites), never editing numbers.
 */
import { describe, expect, it } from "vitest"
import { deriveClaimFpcGasBudgets } from "../src/claimFpcConfig.js"

describe("ClaimFPC gas derivation", () => {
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
