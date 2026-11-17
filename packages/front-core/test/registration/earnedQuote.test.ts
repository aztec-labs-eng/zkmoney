import { describe, expect, it } from "vitest"
import {
  REGISTRATION_ASK_DEPOSIT_TOTAL as ASKS,
  REGISTRATION_SCHEDULE_DEFAULTS,
} from "@obsidion/core/constants"
import { assertEarnedQuote } from "../../src/core/registration/earnedQuote"

const PAID = REGISTRATION_SCHEDULE_DEFAULTS.standard
const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag

describe("earned registration quote", () => {
  it.each([
    undefined,
    { reduced: false, fee: String(PAID.fee), minDeposit: String(PAID.min) },
    // Reduced, but its floor is over the earned ask.
    { reduced: true, fee: String(RANDOM.fee), minDeposit: String(ASKS.earned_tag) },
  ])("rejects missing, paid or stale higher quotes", (terms) => {
    expect(() => assertEarnedQuote(terms, ASKS)).toThrow(
      expect.objectContaining({ code: "registration.earnedUnconfirmed" }),
    )
  })

  it("refuses a quote that prices nothing", () => {
    expect(() => assertEarnedQuote({ reduced: true, fee: "0", minDeposit: "0" }, ASKS)).toThrow(
      expect.objectContaining({ code: "registration.earnedUnconfirmed" }),
    )
  })
})
