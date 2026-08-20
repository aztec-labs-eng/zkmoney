/**
 * ClaimFPC gas declaration drift checks.
 *
 * Overhead canary: the contract's `CLAIM_FPC_OVERHEAD_GAS` (charged once per batch on top of the
 * matched policy budgets) must equal the value the kernel's metering constants derive, so an
 * aztec bump that moves them fails here instead of silently mispricing every batch.
 *
 * Declared-limits canary: a sponsored send declares the shared batch caps exactly (the same
 * numbers the deploy prices into the OPEN entry's per-batch budget), and a refuel the artifact's
 * own `REFUEL_OVERHEAD_GAS` exactly — both with zero teardown, because the circuit sums both
 * limits.
 */
import { describe, expect, it } from "vitest"
import { claimFpcOverheadGas, claimFpcRefuelGas } from "@obsidion/contracts"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
} from "@obsidion/core/constants"
import { claimFpcSponsoredFee } from "../../src/feePaymentMethod/claimFpcCaps.js"
import { claimFpcRefuelFee } from "../../src/feePaymentMethod/claimFpcRefuel.js"
import { meterClaimFpcOverheadGas } from "../../src/feePaymentMethod/claimFpcOverhead.js"

describe("ClaimFPC gas declaration", () => {
  it("pins the artifact's overhead export to the metering constants", () => {
    expect(claimFpcOverheadGas()).toEqual(meterClaimFpcOverheadGas())
  })

  it("declares the shared batch caps as a sponsored tx's limits", () => {
    const { gasSettings } = claimFpcSponsoredFee()
    expect(gasSettings.teardownGasLimits.l2Gas).toBe(0)
    expect({ daGas: gasSettings.gasLimits.daGas, l2Gas: gasSettings.gasLimits.l2Gas }).toEqual({
      daGas: CLAIM_FPC_MAX_BATCH_DA_GAS,
      l2Gas: CLAIM_FPC_MAX_BATCH_L2_GAS,
    })
  })

  it("sizes the caps meaningfully above the entrypoint's own overhead", () => {
    const overhead = claimFpcOverheadGas()
    expect(CLAIM_FPC_MAX_BATCH_DA_GAS).toBeGreaterThan(overhead.daGas)
    expect(CLAIM_FPC_MAX_BATCH_L2_GAS).toBeGreaterThan(overhead.l2Gas)
  })

  it("pins refuel's declared limits to the artifact global", () => {
    const { gasSettings } = claimFpcRefuelFee()
    expect(gasSettings.teardownGasLimits.l2Gas).toBe(0)
    expect({ daGas: gasSettings.gasLimits.daGas, l2Gas: gasSettings.gasLimits.l2Gas }).toEqual(
      claimFpcRefuelGas(),
    )
  })
})
