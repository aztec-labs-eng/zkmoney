/**
 * The golden-ticket threshold check a new ticket signup starts on. It compares base units, so a
 * figure rounded for display can never pass a note one wei short, or refuse one exactly at it.
 */
import { describe, expect, it } from "vitest"
import { ticketEligibility } from "../../src/paylink/ticketThreshold"

const ONE = 10n ** 18n

describe("ticketEligibility", () => {
  it.each([
    ["one wei below", 3n * ONE - 1n, "below_threshold"],
    ["exactly at", 3n * ONE, "eligible"],
  ] as const)("a note %s the threshold is %s", (_label, amount, expected) => {
    expect(ticketEligibility(amount.toString(), (3n * ONE).toString())).toBe(expected)
  })
})
