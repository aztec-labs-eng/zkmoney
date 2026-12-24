// @vitest-environment node
/** How a debit splits into burns within the network's maximum, and what lands after their fees. */
import { describe, expect, it } from "vitest"
import { debitForReceived, withdrawalParts } from "../../src/limits/withdrawalParts"
import { CENT, limitsIn, NETWORK_MAX, PUBLISHED_LIMIT } from "../fixtures/limits"

const IN_SIX = limitsIn(6)

describe("withdrawalParts", () => {
  describe.each([
    ["the network's maximum", NETWORK_MAX],
    ["the network's maximum in six decimals", IN_SIX.networkMax],
    ["a maximum under the published limit", PUBLISHED_LIMIT / 2n],
    ["a maximum with dust under a cent", NETWORK_MAX - 1n],
  ])("within %s", (_, max) => {
    it.each([
      ["one unit", 1n],
      ["one unit under the maximum", max - 1n],
      ["the maximum", max],
      ["one unit over the maximum", max + 1n],
      ["three maximums", max * 3n],
      ["one unit under three maximums", max * 3n - 1n],
      ["two units under three maximums", max * 3n - 2n],
      ["one unit over three maximums", max * 3n + 1n],
      ["four equal parts under the maximum", (max - 1n) * 4n],
    ])("carries %s in the fewest near-equal parts", (_, debit) => {
      const { count, larger, largerCount, smaller } = withdrawalParts(debit, max)!
      expect(larger).toBeLessThanOrEqual(max)
      expect(larger * largerCount + smaller * (count - largerCount)).toBe(debit)
      // One part fewer could not hold it.
      expect((count - 1n) * max).toBeLessThan(debit)
      expect(largerCount).toBeLessThan(count)
      expect(larger - smaller).toBe(largerCount > 0n ? 1n : 0n)
    })
  })

  it.each([
    ["no debit", 0n, NETWORK_MAX],
    ["a negative debit", -1n, NETWORK_MAX],
    ["a part that can hold nothing", NETWORK_MAX, 0n],
    ["a negative maximum", NETWORK_MAX, -1n],
  ])("has no parts for %s", (_, debit, max) => {
    expect(withdrawalParts(debit, max)).toBeUndefined()
  })
})

describe("debitForReceived", () => {
  /** What one part pays, a test input. */
  const FEE = CENT * 125n

  describe.each([
    ["a small fee", NETWORK_MAX, FEE],
    ["a small fee in six decimals", IN_SIX.networkMax, IN_SIX.cent * 125n],
    ["a fee of half the maximum", NETWORK_MAX, NETWORK_MAX / 2n],
    ["a fee one unit under the maximum", NETWORK_MAX, NETWORK_MAX - 1n],
  ])("with %s", (_, max, fee) => {
    /** The most one part lands. */
    const lands = max - fee

    it.each([
      ["one unit", 1n],
      ["the most one part lands", lands],
      ["one unit more than one part lands", lands + 1n],
      ["one unit less than two parts land", lands * 2n - 1n],
      ["the most four parts land", lands * 4n],
    ])("lands exactly %s, in as many parts as it pays fees for", (_, received) => {
      const debit = debitForReceived(received, max, fee)!
      const count = (debit - received) / fee
      expect(debit - count * fee).toBe(received)
      // The parts it pays for can land it, and one fewer could not.
      expect(received).toBeLessThanOrEqual(count * lands)
      expect((count - 1n) * lands).toBeLessThan(received)
      expect(withdrawalParts(debit, max)?.count).toBe(count)
    })
  })

  it("has no debit where the fee takes a whole part", () => {
    expect(debitForReceived(1n, FEE, FEE)).toBeUndefined()
    expect(debitForReceived(1n, FEE - 1n, FEE)).toBeUndefined()
  })
})
