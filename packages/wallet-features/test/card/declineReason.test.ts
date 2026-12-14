import { describe, expect, it } from "vitest"
import copy from "../../src/card/declineReason.copy"
import { declineCode, declineWords } from "../../src/card/declineReason"

describe("decline reasons", () => {
  it.each([
    ["insufficient_funds", "insufficient_funds"],
    ["PER-DAY-CAP", "per_day_cap"],
    ["per txn cap", "per_txn_cap"],
    ["program_ceiling", "program_ceiling"],
    ["card_locked", "card_locked"],
    ["exit_pending", "exit_pending"],
    ["shortfall", "shortfall"],
    ["system_decline", "system"],
    ["provider", "provider"],
  ] as const)("maps %s to %s", (reason, code) => {
    expect(declineCode(reason)).toBe(code)
    expect(declineWords(reason)).toBe(copy[code])
  })

  it("gives a ban, a pause and a compliance block the one neutral wording", () => {
    const words = new Set(["banned", "compliance", "program_paused"].map(declineWords))
    expect(words.size).toBe(1)
    expect([...words][0]).toBe(copy.restricted)
  })

  it("falls back for a missing or unknown reason, and names no internal code", () => {
    expect(declineWords(undefined)).toBe(copy.unknown)
    expect(declineWords("zzz")).toBe(copy.unknown)
    for (const text of Object.values(copy)) expect(text).not.toMatch(/_|\bcap\b.*\bnull\b/)
  })
})
