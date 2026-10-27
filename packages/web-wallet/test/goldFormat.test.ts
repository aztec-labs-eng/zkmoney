import { describe, expect, it } from "vitest"
import { tokenAmountFigure } from "../src/ui/format"
import { parseGoldAmount } from "../src/features/gold/GoldWithdrawSheet"
import { priceAge } from "../src/features/gold/GoldScreen"

describe("tokenAmountFigure", () => {
  it("keeps every significant decimal of a gold amount", () => {
    expect(tokenAmountFigure(25n, 6, "XAUt")).toBe("0.000025 XAUt")
    expect(tokenAmountFigure(1_250_500_000n, 6, "oz")).toBe("1,250.5 oz")
    expect(tokenAmountFigure(0n, 6, "oz")).toBe("0 oz")
  })
})

describe("parseGoldAmount", () => {
  it("takes up to the token's decimals and refuses anything else", () => {
    expect(parseGoldAmount("1.25", 6)).toBe(1_250_000n)
    expect(parseGoldAmount(" 0.000001 ", 6)).toBe(1n)
    expect(parseGoldAmount("0.0000001", 6)).toBeUndefined()
    expect(parseGoldAmount("0", 6)).toBeUndefined()
    expect(parseGoldAmount("1,5", 6)).toBeUndefined()
    expect(parseGoldAmount("", 6)).toBeUndefined()
  })
})

describe("priceAge", () => {
  it("says how old the feed's answer is", () => {
    const now = 1_800_000_000_000
    expect(priceAge(1_800_000_000n, now)).toBe("just now")
    expect(priceAge(1_800_000_000n - 300n, now)).toBe("5 min ago")
    expect(priceAge(1_800_000_000n - 3n * 3600n, now)).toBe("3 h ago")
    expect(priceAge(1_800_000_000n - 3n * 86_400n, now)).toBe("3 days ago")
  })
})
