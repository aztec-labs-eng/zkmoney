import { describe, expect, it } from "vitest"
import { pickedAmount } from "../src/features/onboarding/steps/DepositAddress"

describe("pickedAmount", () => {
  it("keeps the fee token's units", () => {
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 18 }, false)).toBe(15n * 10n ** 18n)
  })
  it("scales a whole ask into a 6-decimal token", () => {
    expect(pickedAmount(15n * 10n ** 18n, 18, { decimals: 6 }, false)).toBe(15_000_000n)
  })
  it("rounds a partial remainder up, never under", () => {
    expect(pickedAmount(10n ** 18n + 1n, 18, { decimals: 6 }, false)).toBe(1_000_001n)
  })
  it("pads a swapped token so the sweep's conversion allowance still covers the ask", () => {
    const paid = pickedAmount(15n * 10n ** 18n, 18, { decimals: 6 }, true)
    expect(paid).toBe(15_151_516n)
    // The sweep values a swapped balance at 99% of parity.
    expect((paid * 10n ** 12n * 99n) / 100n).toBeGreaterThanOrEqual(15n * 10n ** 18n)
  })
})
