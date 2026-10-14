import { describe, expect, it } from "vitest"
import { EARNED_QUOTE_ERROR, assertEarnedQuote } from "../src/features/onboarding/earnedQuote"

describe("earned registration quote", () => {
  const EARNED = { reduced: true, fee: "500000000000000000", minDeposit: "4500000000000000000" }

  it.each([
    undefined,
    { reduced: false, fee: "5000000000000000000", minDeposit: "10000000000000000000" },
    { reduced: true, fee: "500000000000000000", minDeposit: "5000000000000000000" },
  ])("rejects missing, paid or stale higher quotes", (terms) => {
    expect(() => assertEarnedQuote(terms)).toThrow(EARNED_QUOTE_ERROR)
  })

  it("refuses a quote that prices nothing", () => {
    expect(() => assertEarnedQuote({ reduced: true, fee: "0", minDeposit: "0" })).toThrow(
      EARNED_QUOTE_ERROR,
    )
  })

  it("accepts a signed earned quote inside the earned ask", () => {
    expect(() => assertEarnedQuote(EARNED)).not.toThrow()
  })
})
