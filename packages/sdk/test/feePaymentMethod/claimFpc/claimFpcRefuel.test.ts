import { GasFees } from "@aztec-labs/stdlib/gas"
import { describe, expect, it } from "vitest"
import {
  claimFpcRefuelFee,
  claimFpcRefuelMaxFee,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcRefuel.js"

describe("claimFpcRefuelMaxFee", () => {
  it("is the fee ClaimFPC's refuel bounds a claim by: DA and L2 gas, teardown included, at the FPC's max fees", () => {
    // ClaimFPC's _assert_fee_within_max: (gas_limits + teardown_gas_limits) x max_fees_per_gas.
    const fees = new GasFees(3n, 10n ** 15n)
    const { gasLimits, teardownGasLimits, maxFeesPerGas } = claimFpcRefuelFee(fees).gasSettings
    const daGas = BigInt(gasLimits.daGas + teardownGasLimits.daGas)
    const l2Gas = BigInt(gasLimits.l2Gas + teardownGasLimits.l2Gas)
    expect(daGas).toBeGreaterThan(0n)
    expect(maxFeesPerGas).toEqual(fees)
    expect(claimFpcRefuelMaxFee(fees)).toBe(daGas * 3n + l2Gas * 10n ** 15n)
  })
})
