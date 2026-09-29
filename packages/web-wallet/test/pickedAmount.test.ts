import { describe, expect, it } from "vitest"
import { SIPA_SWAP_MAX_SLIPPAGE_BPS } from "@obsidion/core/constants"
import { creditedBalance, pickedAmount } from "../src/features/onboarding/steps/DepositAddress"

const DAI = "0x000000000000000000000000000000000000d4d4"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"

describe("pickedAmount", () => {
  it("keeps the fee token's units", () => {
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 18 })).toBe(15n * 10n ** 18n)
  })
  it("scales a whole ask into a 6-decimal token", () => {
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 6 })).toBe(15_000_000n)
  })
  it("rounds a partial remainder up, never under", () => {
    expect(pickedAmount(10n ** 18n + 1n, 18, { decimals: 6 })).toBe(1_000_001n)
  })
  it("pads a swapped token so the balance covers the ask after the conversion allowance", () => {
    const paid = pickedAmount(15n * 10n ** 18n, 18, { decimals: 6 }, true)
    expect(paid).toBe(15_151_516n)
    // What the sweep gate credits: the balance less the allowance, in fee-token units.
    const settles = (raw: bigint) =>
      (raw * 10n ** 12n * (10_000n - SIPA_SWAP_MAX_SLIPPAGE_BPS)) / 10_000n
    expect(settles(paid) >= 15n * 10n ** 18n).toBe(true)
    // A top-up onto a swapped holding: what is held settles short, the padded remainder makes it up.
    const held = 5_000_000n
    const credited = creditedBalance(held * 10n ** 12n, USDC, DAI)
    const topUp = pickedAmount(15n * 10n ** 18n - credited, 18, { decimals: 6 }, true)
    expect(settles(held + topUp) >= 15n * 10n ** 18n).toBe(true)
    expect(creditedBalance(held * 10n ** 12n, DAI, DAI)).toBe(held * 10n ** 12n)
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 18 }, true)).toBe(
      15_151_515_151_515_151_516n,
    )
  })
})
