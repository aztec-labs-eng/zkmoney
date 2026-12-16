import { describe, expect, it } from "vitest"
import { chunks } from "../src/vault.js"
import {
  blockerText,
  declineReasonText,
  formatCents,
  parseDollars,
  userCanUnlock,
} from "../src/words.js"

describe("plain words", () => {
  it("explains each decline reason of the design", () => {
    for (const reason of ["restricted", "card_locked", "shortfall_unpaid", "cap_reached", "insufficient_funds", "system_decline"]) {
      expect(declineReasonText(reason)).not.toContain("_")
    }
    expect(declineReasonText("cap_reached")).toMatch(/cap/)
    expect(declineReasonText("something_new")).toBe("The purchase was declined.")
    expect(declineReasonText(undefined)).toBe("The purchase was declined.")
  })

  it("names each blocker", () => {
    expect(blockerText("forced_charge_reserve")).toBe("Reserve for late charges")
  })

  it("lets the user unlock only a lock the user made", () => {
    expect(userCanUnlock("locked_user")).toBe(true)
    for (const s of ["locked_provider", "blocked", "locked_exit", "active", "cancelled"] as const) {
      expect(userCanUnlock(s)).toBe(false)
    }
  })

  it("formats and parses money", () => {
    expect(formatCents("41260")).toBe("412.60")
    expect(formatCents("-5")).toBe("-0.05")
    expect(formatCents("123456789")).toBe("1,234,567.89")
    expect(parseDollars("12.5")).toBe(1250n)
    expect(parseDollars("12")).toBe(1200n)
    expect(parseDollars("12.345")).toBeUndefined()
    expect(parseDollars("abc")).toBeUndefined()
  })
})

describe("token transfer chunks", () => {
  it("splits an amount at the transfer cap", () => {
    expect(chunks(25n, 10n)).toEqual([10n, 10n, 5n])
    expect(chunks(10n, 10n)).toEqual([10n])
    expect(chunks(0n, 10n)).toEqual([])
  })
  it("refuses a zero cap", () => {
    expect(() => chunks(5n, 0n)).toThrow(/positive/)
  })
})
