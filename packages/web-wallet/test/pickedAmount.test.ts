import { describe, expect, it } from "vitest"
import { pickedAmount } from "../src/features/onboarding/steps/DepositAddress"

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
    expect((paid * 10n ** 12n * 9_900n) / 10_000n >= 15n * 10n ** 18n).toBe(true)
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 18 }, true)).toBe(
      15_151_515_151_515_151_516n,
    )
  })
})
