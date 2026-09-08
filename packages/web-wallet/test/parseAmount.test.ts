import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { parseAmount } from "../src/ui/format"

describe("parseAmount", () => {
  it("accepts what parseUnits accepts, as a number", () => {
    for (const [text, n] of [
      ["2", 2],
      ["2.", 2],
      [".5", 0.5],
      ["10.25", 10.25],
    ] as const) {
      expect(parseAmount(text)).toBe(n)
      expect(() => parseUnits(text, 18)).not.toThrow()
    }
  })

  it("rejects everything parseUnits would throw on or that is not a positive-shaped amount", () => {
    for (const text of ["2-", "1e3", "-1", "", ".", " 2", "2 ", "abc", "1,5", "Infinity"]) {
      expect(parseAmount(text), text).toBeNaN()
    }
  })
})
