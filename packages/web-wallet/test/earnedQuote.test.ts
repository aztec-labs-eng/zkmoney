import { describe, expect, it } from "vitest"
import { assertEarnedQuote } from "../src/features/onboarding/earnedQuote"

describe("earned registration quote", () => {
  it.each([
    undefined,
    { reduced: false, fee: "5000000000000000000", minDeposit: "10000000000000000000" },
    { reduced: true, fee: "500000000000000000", minDeposit: "5000000000000000000" },
  ])("rejects missing, paid or stale higher quotes", (terms) => {
    expect(() => assertEarnedQuote(terms)).toThrow("earned tag price has not been confirmed")
  })
  it("accepts a signed earned quote totaling 5 DAI", () => {
    expect(() =>
      assertEarnedQuote({
        reduced: true,
        fee: "500000000000000000",
        minDeposit: "4500000000000000000",
      }),
    ).not.toThrow()
  })
})
