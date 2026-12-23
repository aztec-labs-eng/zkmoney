import { GasFees } from "@aztec-labs/stdlib/gas"
import { claimFpcRefuelGas } from "@obsidion/contracts"
import { FEE_MULTIPLIER } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import {
  CLAIM_FPC_REFUEL_GAS,
  claimFpcRefuelFee,
  claimFpcRefuelFees,
  claimFpcRefuelMaxFee,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcRefuel.js"

it("declares the gas the pinned ClaimFPC allows a refuel", () => {
  expect(CLAIM_FPC_REFUEL_GAS).toEqual(claimFpcRefuelGas())
})

describe("claimFpcRefuelMaxFee", () => {
  it("is the fee ClaimFPC's refuel bounds a claim by: its gas limits at the declared max fees", () => {
    const fees = new GasFees(3n, 10n ** 15n)
    const { gasLimits, teardownGasLimits, maxFeesPerGas } = claimFpcRefuelFee(fees).gasSettings
    expect(gasLimits.daGas).toBe(CLAIM_FPC_REFUEL_GAS.daGas)
    expect(gasLimits.l2Gas).toBe(CLAIM_FPC_REFUEL_GAS.l2Gas)
    expect(teardownGasLimits.isEmpty()).toBe(true)
    expect(maxFeesPerGas).toEqual(fees)
    expect(claimFpcRefuelMaxFee(fees)).toBe(
      BigInt(CLAIM_FPC_REFUEL_GAS.daGas) * 3n + BigInt(CLAIM_FPC_REFUEL_GAS.l2Gas) * 10n ** 15n,
    )
  })
})

describe("claimFpcRefuelFees", () => {
  const uniform = (fee: bigint) => new GasFees(fee, fee)
  /** What a refuel pays at one wei per gas in both dimensions: its declared gas. */
  const GAS = claimFpcRefuelMaxFee(uniform(1n))
  const BASE = new GasFees(10n ** 11n, 10n ** 12n)
  const MARKET = BASE.mul(FEE_MULTIPLIER)
  const COST = claimFpcRefuelMaxFee(MARKET)

  it.each([
    ["the market fee for a deposit that covers a refuel at it", COST, MARKET],
    ["the market fee, and no more, for a larger deposit", COST * 1_000n, MARKET],
    ["nothing for a deposit a unit short of a refuel at the market fee", COST - 1n, undefined],
    ["nothing for a deposit of nothing", 0n, undefined],
  ])("declares %s", (_, amount, declared) => {
    expect(claimFpcRefuelFees(amount, BASE)).toEqual(declared)
  })

  it.each([COST, COST + 12_345n, GAS * 10n ** 16n])(
    "never declares more than a deposit of %d holds, the bound refuel asserts",
    (amount) => {
      expect(claimFpcRefuelMaxFee(claimFpcRefuelFees(amount, BASE)!)).toBeLessThanOrEqual(amount)
    },
  )
})
