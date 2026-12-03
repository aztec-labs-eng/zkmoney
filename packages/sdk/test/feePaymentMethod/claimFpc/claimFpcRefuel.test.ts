import { GasFees } from "@aztec-labs/stdlib/gas"
import { describe, expect, it } from "vitest"
import {
  claimFpcRefuelFee,
  claimFpcRefuelFees,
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

describe("claimFpcRefuelFees", () => {
  const uniform = (fee: bigint) => new GasFees(fee, fee)
  /** What a refuel pays at one wei per gas in both dimensions: its declared gas. */
  const GAS = claimFpcRefuelMaxFee(uniform(1n))
  const FPC = uniform(10n ** 15n)
  /** An L2 base fee of 1e12, so an unsponsored tx declares 2e12. */
  const BASE = new GasFees(0n, 10n ** 12n)

  it.each([
    [
      "the FPC's fee-per-gas for a deposit that covers it, whatever the base fee",
      claimFpcRefuelMaxFee(FPC),
      FPC,
      uniform(10n ** 16n),
      FPC,
    ],
    [
      "the most a smaller deposit can pay",
      GAS * 3n * 10n ** 12n + 1n,
      FPC,
      BASE,
      uniform(3n * 10n ** 12n),
    ],
    [
      "exactly the market fee for the smallest deposit worth claiming",
      GAS * 2n * 10n ** 12n,
      FPC,
      BASE,
      uniform(2n * 10n ** 12n),
    ],
    [
      "nothing for a deposit below the market L2 fee",
      GAS * 2n * 10n ** 12n - 1n,
      FPC,
      BASE,
      undefined,
    ],
    [
      "nothing for a deposit below the market DA fee",
      GAS * 5n * 10n ** 12n,
      FPC,
      new GasFees(4n * 10n ** 12n, 10n ** 12n),
      undefined,
    ],
    [
      "nothing for a deposit below the FPC's fee-per-gas while the market fee is above it",
      claimFpcRefuelMaxFee(uniform(10n ** 13n)) - 1n,
      uniform(10n ** 13n),
      new GasFees(0n, 8n * 10n ** 12n),
      undefined,
    ],
  ])("declares %s", (_, amount, fpcFees, baseFees, declared) => {
    expect(claimFpcRefuelFees(amount, fpcFees, baseFees)).toEqual(declared)
  })

  it.each([GAS * 2n * 10n ** 12n, GAS * 7n * 10n ** 12n + 12_345n, claimFpcRefuelMaxFee(FPC) - 1n])(
    "never declares more than a deposit of %d holds, the bound refuel asserts",
    (amount) => {
      expect(claimFpcRefuelMaxFee(claimFpcRefuelFees(amount, FPC, BASE)!)).toBeLessThanOrEqual(
        amount,
      )
    },
  )
})
