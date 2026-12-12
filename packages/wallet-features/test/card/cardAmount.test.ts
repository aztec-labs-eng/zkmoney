import { describe, expect, it } from "vitest"
import { parseTokenAmount } from "../../src/card/cardAmount"

describe("parseTokenAmount", () => {
  it("reads whole and fractional amounts into base units", () => {
    expect(parseTokenAmount("12", 18)).toBe(12n * 10n ** 18n)
    expect(parseTokenAmount("12.5", 18)).toBe(125n * 10n ** 17n)
    expect(parseTokenAmount(" 0.000001 ", 6)).toBe(1n)
  })

  it("refuses zero, signs, extra digits and text", () => {
    for (const text of ["0", "0.0", "-1", "1e3", "", "abc", "1.2.3"])
      expect(parseTokenAmount(text, 18)).toBeUndefined()
    expect(parseTokenAmount("0.0000001", 6)).toBeUndefined()
  })

  it("never rounds through a float", () => {
    expect(parseTokenAmount("9007199254740993", 0)).toBe(9007199254740993n)
  })
})
