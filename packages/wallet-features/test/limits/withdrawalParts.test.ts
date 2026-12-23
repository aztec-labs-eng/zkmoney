// @vitest-environment node
/** How a debit splits into burns within the network's maximum, and what lands after their fees. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { debitForReceived, withdrawalParts } from "../../src/limits/withdrawalParts"

const dai = (amount: string) => parseUnits(amount, 18)
const CAP = dai("5166")
const FEE = dai("1.25")
/** The most one part lands. */
const LANDS = CAP - FEE

describe("withdrawalParts", () => {
  it.each([
    ["one unit", 1n, 1n],
    ["the maximum", CAP, 1n],
    ["one unit over the maximum", CAP + 1n, 2n],
    ["20,000", dai("20000"), 4n],
    ["an exact multiple of the maximum", CAP * 3n, 3n],
    ["one unit under a multiple", CAP * 3n - 1n, 3n],
  ])("carries %s in the fewest near-equal parts within the maximum", (_, debit, count) => {
    const parts = withdrawalParts(debit, CAP)!
    expect(parts.count).toBe(count)
    expect(parts.larger).toBeLessThanOrEqual(CAP)
    expect(parts.larger - parts.smaller).toBe(parts.largerCount > 0n ? 1n : 0n)
    expect(parts.larger * parts.largerCount + parts.smaller * (count - parts.largerCount)).toBe(
      debit,
    )
  })

  it("has no parts for no debit, or while a part can hold nothing", () => {
    expect(withdrawalParts(0n, CAP)).toBeUndefined()
    expect(withdrawalParts(CAP, 0n)).toBeUndefined()
  })
})

describe("debitForReceived", () => {
  it.each([
    ["one unit", 1n, 1n],
    ["the most one part lands", LANDS, 1n],
    ["one unit more than one part lands", LANDS + 1n, 2n],
    ["10,000", dai("10000"), 2n],
    ["the most four parts land", LANDS * 4n, 4n],
  ])("lands exactly %s once each of its parts pays the fee", (_, received, count) => {
    const debit = debitForReceived(received, CAP, FEE)!
    const parts = withdrawalParts(debit, CAP)!
    expect(parts.count).toBe(count)
    expect(debit - parts.count * FEE).toBe(received)
  })

  it("has no debit where the fee takes a whole part", () => {
    expect(debitForReceived(1n, FEE, FEE)).toBeUndefined()
  })
})
