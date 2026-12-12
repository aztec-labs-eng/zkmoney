import { describe, expect, it } from "vitest"
import copy from "../../src/card/card.copy"
import { cardFailureWords } from "../../src/card/cardFailure"
import { fmt } from "../../src/fmt"

const refused = (status: number, error: string, availableUnits?: string) =>
  ({ kind: "refused", refusal: { status, error, availableUnits, retry: false } } as const)

describe("cardFailureWords", () => {
  it("says how much is free to withdraw when the co-signature is refused", () => {
    expect(cardFailureWords(refused(409, "INSUFFICIENT_FUNDS", String(4n * 10n ** 18n)))).toBe(
      fmt(copy.withdraw.refused.INSUFFICIENT_FUNDS, { available: "$4.00" }),
    )
  })

  it.each([
    ["paused", refused(503, "paused"), copy.errors.paused],
    ["geo block", refused(451, "geo_blocked"), copy.errors.geo],
    ["provider outage", refused(502, "provider_failed"), copy.errors.provider],
    ["stale data", refused(409, "STALE_DATA"), copy.withdraw.refused.STALE_DATA],
    ["other 409", refused(409, "OTHER_REASON"), copy.withdraw.refused.other],
    ["server error", refused(500, "internal"), copy.errors.other],
    ["bad amount", { kind: "amount" } as const, copy.errors.amount],
    [
      "over the note limit",
      { kind: "overNote", max: 1000n * 10n ** 18n } as const,
      fmt(copy.withdraw.overNote, { max: "$1,000.00" }),
    ],
  ])("words %s", (_name, failure, words) => {
    expect(cardFailureWords(failure)).toBe(words)
  })
})
