import { describe, expect, it } from "vitest"

import {
  checks,
  confidence,
  WEIGHTS,
  type Check,
  type CheckName,
  type CheckState,
  type Evidence,
} from "./confidence"

const NAMES = Object.keys(WEIGHTS) as CheckName[]
const STATES: CheckState[] = [
  "proved",
  "verified",
  "read",
  "pending",
  "standin",
  "failed",
  "absent",
]

const proved = (names: readonly CheckName[] = NAMES): Check[] =>
  names.map((name) => ({ name, state: "proved" }))

const best: Evidence = {
  signed: true,
  invoice: { bound: true, sender: true, amount: "same", currency: "same", account: "same" },
  bank: true,
  payout: { signedBy: "Bridge", join: { agrees: true } },
}

describe("confidence", () => {
  it("weights sum to 100", () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100)
  })

  it("is 100 when every check is proved, with nothing missing", () => {
    expect(confidence(proved())).toEqual({ score: 100, missing: [] })
    expect(confidence(proved(["signature", "amount"]))).toEqual({ score: 100, missing: [] })
  })

  it("never reaches 100 while any check is short of proved", () => {
    // Every assignment of states to the six checks.
    const total = STATES.length ** NAMES.length
    for (let n = 0; n < total; n++) {
      let rest = n
      const set = NAMES.map((name) => {
        const state = STATES[rest % STATES.length]!
        rest = Math.floor(rest / STATES.length)
        return { name, state }
      })
      const { score, missing } = confidence(set)
      const all = set.every((c) => c.state === "proved")
      expect(score === 100).toBe(all)
      expect(missing.length === 0).toBe(all)
      expect(score).toBeGreaterThanOrEqual(0)
    }
  })

  it("stays under 100 when the only gap is half credit on the smallest weight", () => {
    const set = proved().map((c) =>
      c.name === "sender" ? { ...c, state: "verified" as const } : c,
    )
    expect(confidence(set).score).toBe(95)
  })

  it("gives verified half credit and read none", () => {
    const one = (state: CheckState) => confidence([{ name: "amount", state }]).score
    expect(one("verified")).toBe(50)
    expect(one("read")).toBe(0)
    expect(one("pending")).toBe(0)
    expect(one("standin")).toBe(0)
    expect(one("failed")).toBe(0)
    expect(one("absent")).toBe(0)
  })

  it("is zero with nothing to check", () => {
    expect(confidence([])).toEqual({ score: 0, missing: [] })
  })

  it("says one line per missing check", () => {
    const { missing } = confidence([
      { name: "signature", state: "verified" },
      { name: "amount", state: "read" },
      { name: "sender", state: "pending" },
      { name: "payout", state: "standin" },
      { name: "account", state: "failed", note: "proof names another account" },
      { name: "currency", state: "proved" },
    ])
    expect(missing).toEqual([
      "Signature: checked by this browser, not proven",
      "Amount: read, not proven",
      "Sender on invoice: not proven yet",
      "Payout: stand-in delivery, not Bridge",
      "Account: proof names another account",
    ])
  })
})

describe("checks", () => {
  it("before any proof, only the browser's signature check counts", () => {
    const set = checks({ signed: true, invoice: null, bank: true, payout: null })
    expect(confidence(set).score).toBe(10)
  })

  it("never proves the signature on this page; the currency is the proof's pick", () => {
    const set = checks(best)
    expect(set.find((c) => c.name === "signature")?.state).toBe("verified")
    expect(set.find((c) => c.name === "currency")?.state).toBe("proved")
    expect(confidence(set)).toEqual({
      score: 90,
      missing: ["Signature: checked by this browser, not proven"],
    })
  })

  it("never counts a stand-in delivery as proved", () => {
    const set = checks({ ...best, payout: { signedBy: "this browser", join: { agrees: true } } })
    expect(set.find((c) => c.name === "payout")?.state).toBe("standin")
    expect(confidence(set).score).toBe(70)
  })

  it("proves nothing from a proof that misses the signed body", () => {
    const set = checks({ ...best, invoice: { ...best.invoice!, bound: false } })
    for (const name of ["sender", "amount", "currency", "account"] as const) {
      expect(set.find((c) => c.name === name)?.state).not.toBe("proved")
    }
  })

  it("marks a contradiction as failed", () => {
    const set = checks({
      ...best,
      invoice: { bound: true, sender: false, amount: "other", currency: "other", account: "other" },
      payout: {
        signedBy: "Bridge",
        join: { agrees: false, on: "amount", invoice: "101.95 EUR", payout: "100.00 EUR" },
      },
    })
    expect(confidence(set).missing).toEqual([
      "Signature: checked by this browser, not proven",
      "Sender on invoice: not on the invoice",
      "Amount: the proof found a different figure",
      "Currency: the proof found a different currency",
      "Account: the proof names another account",
      "Payout: differs on amount",
    ])
  })

  it("names the proof's own figure when the invoice gives one", () => {
    const set = checks({
      ...best,
      invoice: {
        ...best.invoice!,
        amount: "other",
        currency: "other",
        note: "the proof found 12.00 EUR",
      },
    })
    expect(confidence(set).missing).toContain("Amount: the proof found 12.00 EUR")
  })

  it("says what a closed proof did not find", () => {
    const set = checks({
      ...best,
      invoice: { bound: true, sender: true, amount: "none", currency: "none", account: "none" },
    })
    expect(confidence(set).missing).toEqual([
      "Signature: checked by this browser, not proven",
      "Amount: no figure in the proof",
      "Currency: no currency in the proof",
      "Account: no account in the proof",
    ])
  })

  it("fails a total the escrow would call ambiguous", () => {
    const set = checks({
      ...best,
      invoice: { ...best.invoice!, amount: "ambiguous", currency: null },
    })
    expect(confidence(set).missing).toContain("Amount: the proof cannot pick one total")
    expect(set.find((c) => c.name === "currency")?.state).toBe("read")
  })

  it("drops the account and payout on a wallet payment and rescales", () => {
    const set = checks({ ...best, bank: false, payout: null })
    expect(set.map((c) => c.name)).toEqual(["signature", "sender", "amount", "currency"])
    expect(confidence(set).score).toBe(83)
  })

  it("says a stopped payout proof stopped", () => {
    const set = checks({ ...best, payout: { stopped: true } })
    expect(confidence(set).missing).toContain("Payout: proof stopped")
  })
})
