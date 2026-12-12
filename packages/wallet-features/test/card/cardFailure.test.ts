import { describe, expect, it } from "vitest"
import { cardFailureWords } from "../../src/card/cardFailure"

const refused = (status: number, error: string, availableUnits?: string) =>
  ({ kind: "refused", refusal: { status, error, availableUnits, retry: false } }) as const

describe("cardFailureWords", () => {
  it("says how much is free to withdraw when the co-signature is refused", () => {
    expect(cardFailureWords(refused(409, "INSUFFICIENT_FUNDS", String(4n * 10n ** 18n)))).toBe(
      "Only $4.00 is free to withdraw now.",
    )
  })

  it.each([
    ["paused", refused(503, "paused"), "Card applications are paused."],
    ["geo block", refused(451, "geo_blocked"), "The card is not available where you are."],
    ["provider outage", refused(502, "provider_failed"), "The card provider did not answer. Try again."],
    ["stale data", refused(409, "STALE_DATA"), "The Vault is syncing. Try again in a minute."],
    ["other 409", refused(409, "OTHER_REASON"), "The Card System refused the withdrawal."],
    ["server error", refused(500, "internal"), "Something went wrong. Try again."],
    ["bad amount", { kind: "amount" } as const, "Enter an amount, such as 25 or 25.50."],
    [
      "over the note limit",
      { kind: "overNote", max: 1000n * 10n ** 18n } as const,
      "That amount is above the note limit. Withdraw $1,000.00 or less at a time.",
    ],
  ])("words %s", (_name, failure, words) => {
    expect(cardFailureWords(failure)).toBe(words)
  })
})
