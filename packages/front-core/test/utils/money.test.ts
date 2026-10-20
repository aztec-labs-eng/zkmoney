import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"

import { dollars, money } from "../../src/utils/money"

const at = (v: string, d = 18) => parseUnits(v, d)

describe("money", () => {
  it.each([
    ["0", "$0"],
    ["600", "$600"],
    ["46.5", "$46.50"],
    ["1240", "$1,240"],
    ["1234567.89", "$1,234,567.89"],
    ["33.333333333333333333", "$33.33"],
    ["66.666666666666666666", "$66.67"],
    ["0.005", "$0.01"],
    ["2.675", "$2.68"],
    ["0.004999999", "<$0.01"],
    ["0.000000000000000001", "<$0.01"],
    ["99.995", "$100"],
  ])("formats %s as %s", (v, out) => {
    expect(money(at(v), 18)).toBe(out)
  })

  it("never shows more than two decimals", () => {
    for (let i = 1n; i < 2000n; i += 7n) {
      expect(money(i * 1_234_567n, 6)).toMatch(/^(<)?\$[\d,]+(\.\d{2})?$/)
    }
  })

  it("drops the sign", () => {
    expect(money(-at("12.5", 6), 6)).toBe("$12.50")
  })

  it("keeps the cents when asked", () => {
    expect(money(at("1240"), 18, { cents: true })).toBe("$1,240.00")
    expect(money(at("12.3"), 18, { cents: true })).toBe("$12.30")
  })

  it("handles any decimals", () => {
    expect(money(4650n, 2)).toBe("$46.50")
    expect(money(465n, 1)).toBe("$46.50")
    expect(money(46n, 0)).toBe("$46")
  })
})

describe("dollars", () => {
  it.each([
    [5, "$5"],
    [2.5, "$2.50"],
    [1.005, "$1.01"],
    [0.1 + 0.2, "$0.30"],
    [1240, "$1,240"],
    [0.001, "<$0.01"],
  ])("formats %s as %s", (v, out) => {
    expect(dollars(v)).toBe(out)
  })
})
