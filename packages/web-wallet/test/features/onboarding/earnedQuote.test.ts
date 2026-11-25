import { describe, expect, it } from "vitest"
import { askRules } from "../../../src/features/registration/askRules"
import { assertEarnedQuote } from "@obsidion/wallet-features/registration/earnedQuote"
import { PAID, RANDOM, RANDOM_ASK } from "../../support/registrationPrices"

describe("earned registration quote", () => {
  it.each([
    undefined,
    { reduced: false, fee: String(PAID.fee), minDeposit: String(PAID.min) },
    // Reduced, but its floor is over the earned ask.
    { reduced: true, fee: String(RANDOM.fee), minDeposit: String(RANDOM_ASK) },
  ])("rejects missing, paid or stale higher quotes", (terms) => {
    expect(() => assertEarnedQuote(askRules, terms)).toThrow(
      expect.objectContaining({ code: "registration.earnedUnconfirmed" }),
    )
  })

  it("refuses a quote that prices nothing", () => {
    expect(() => assertEarnedQuote(askRules, { reduced: true, fee: "0", minDeposit: "0" })).toThrow(
      expect.objectContaining({ code: "registration.earnedUnconfirmed" }),
    )
  })
})
