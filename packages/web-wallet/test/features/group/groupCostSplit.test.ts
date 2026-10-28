// @vitest-environment node
/** The add-a-cost split fills itself in: parts always add up to the total, typed amounts hold, and
 *  a mode switch carries the parts over. */
import { describe, expect, it } from "vitest"
import {
  carryOver,
  filledAmounts,
  partsInCents,
  sharesFromAmounts,
  spread,
  toCents,
} from "../../../src/features/group/costSplit"

const ROSTER = ["me", "maya", "sam", "ada"]

describe("cost split", () => {
  it("reads typed dollars as cents", () => {
    expect(toCents("186")).toBe(18600n)
    expect(toCents("46.5")).toBe(4650n)
    expect(toCents("0.05")).toBe(5n)
    expect(toCents("")).toBeUndefined()
    expect(toCents("1.234")).toBeUndefined()
  })

  it("spreads a total so the parts add up", () => {
    expect(spread(10000n, [1n, 1n, 1n])).toEqual([3334n, 3333n, 3333n])
    expect(spread(10000n, [2n, 1n, 1n])).toEqual([5000n, 2500n, 2500n])
    expect(spread(0n, [1n, 1n])).toEqual([0n, 0n])
  })

  it("fills every amount, and shares what is left among the untyped", () => {
    expect(filledAmounts("186", ROSTER, {})).toEqual({
      me: "46.50",
      maya: "46.50",
      sam: "46.50",
      ada: "46.50",
    })
    expect(filledAmounts("186", ROSTER, { sam: "90" })).toEqual({
      me: "32.00",
      maya: "32.00",
      sam: "90",
      ada: "32.00",
    })
  })

  it("turns amounts into the smallest whole shares", () => {
    expect(
      sharesFromAmounts(ROSTER, { me: "46.50", maya: "46.50", sam: "46.50", ada: "46.50" }),
    ).toEqual({
      me: "1",
      maya: "1",
      sam: "1",
      ada: "1",
    })
    expect(sharesFromAmounts(["a", "b"], { a: "100", b: "50" })).toEqual({ a: "2", b: "1" })
  })

  it("carries the parts over on a mode switch", () => {
    const shares = partsInCents("100", ["a", "b"], "shares", { a: "3", b: "1" })
    expect(shares).toEqual({ a: 7500n, b: 2500n })
    expect(carryOver("exact", "100", ["a", "b"], shares).typed).toEqual({ a: "75.00", b: "25.00" })
    expect(carryOver("shares", "100", ["a", "b"], shares).weights).toEqual({ a: "3", b: "1" })
    // An even split stays untyped, so it keeps following the total.
    const even = partsInCents("100", ["a", "b"], "equal", {})
    expect(carryOver("exact", "100", ["a", "b"], even).typed).toEqual({})
  })
})
