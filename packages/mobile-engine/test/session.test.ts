// The balance the app is shown: Main's stored read, complete once read after the deposits settled.
import type { BalanceEntry } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { depositsSettled, shownBalance } from "../src/app/session"

const DAI = { symbol: "DAI", decimals: 18 }
const read = (readAt?: number): BalanceEntry => ({ scope: "s", token: "t", atomic: 5n, readAt })

describe("shownBalance", () => {
  it("shows nothing before Main's first read", () => {
    expect(shownBalance(undefined, 10, DAI)).toBeUndefined()
  })

  it("is complete only for a read after the deposits settled", () => {
    expect(shownBalance(read(20), 10, DAI)).toEqual({ atomic: "5", ...DAI, complete: true })
    expect(shownBalance(read(10), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(5), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(), 10, DAI)?.complete).toBe(false)
  })

  it("is incomplete while a deposit pass fell short or a sweep settles", () => {
    expect(shownBalance(read(20), undefined, DAI)?.complete).toBe(false)
  })
})

describe("depositsSettled", () => {
  const none = { records: [] }
  const waiting = { records: [{ phase: "claimed" }, { phase: "pendingClaim" }] }

  it("holds nothing until the claim replayed every deposit", () => {
    expect(depositsSettled(false, none, undefined)).toBeUndefined()
    expect(depositsSettled(true, none, undefined)).toBe(0)
  })

  it("holds nothing while a swept deposit waits on L2", () => {
    expect(depositsSettled(true, waiting, 30)).toBeUndefined()
  })

  it("dates from the claim's last balance read", () => {
    expect(depositsSettled(true, { records: [{ phase: "claimed" }] }, 30)).toBe(30)
  })
})
