import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { amountProblem } from "../../src/utils/amountInput"
import { floorAtomic, floorTo, floorToCents, parseAmount } from "../../src/utils/amountText"

describe("parseAmount", () => {
  it("is NaN exactly when amountProblem finds one", () => {
    expect(parseAmount("10.25")).toBe(10.25)
    for (const text of ["", "2-", "1e3", "1.111"]) expect(parseAmount(text), text).toBeNaN()
  })

  it("rejects amounts whose cents cannot survive the number conversion", () => {
    expect(parseAmount("9007199254740993")).toBeNaN()
    expect(parseAmount("90071992547409.91")).toBeNaN()
    expect(parseAmount("1000000000.01")).toBe(1000000000.01)
  })
})

describe("floorToCents", () => {
  it("drops sub-cent dust so MAX text always passes and never overspends", () => {
    expect(floorToCents(parseUnits("4.119999999999999999", 18), 18)).toBe("4.11")
    expect(floorToCents(parseUnits("100", 18), 18)).toBe("100")
    expect(floorToCents(parseUnits("0.000001", 6), 6)).toBe("0")
    expect(amountProblem(floorToCents(parseUnits("4.119999999999999999", 18), 18))).toBeUndefined()
  })
})

describe("floorTo", () => {
  it("floors to the places asked, and keeps a token with no more decimals than that whole", () => {
    expect(floorTo(parseUnits("1.23456", 6), 6, 4)).toBe("1.2345")
    expect(floorAtomic(parseUnits("1.23456", 6), 6, 4)).toBe(parseUnits("1.2345", 6))
    expect(floorAtomic(123n, 2, 2)).toBe(123n)
    expect(floorAtomic(123n, 1, 2)).toBe(123n)
  })
})
