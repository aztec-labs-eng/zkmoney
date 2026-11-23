import { describe, expect, it } from "vitest"
import { requestAmountLabel, toCents, usdBalance, usdFromCents } from "../src/format"

describe("toCents", () => {
  it("rounds an 18-decimal amount down, or up only when a fraction of a cent remains", () => {
    const cent = 10n ** 16n
    expect(toCents(123n * cent, 18, true)).toBe(123n)
    expect(toCents(123n * cent + 1n, 18, false)).toBe(123n)
    expect(toCents(123n * cent + 1n, 18, true)).toBe(124n)
  })

  it("scales a token with two or fewer decimals up to cents", () => {
    expect(toCents(5n, 2, false)).toBe(5n)
    expect(toCents(5n, 0, false)).toBe(500n)
  })
})

describe("usdFromCents", () => {
  it("groups the dollars and keeps two cent digits", () => {
    expect(usdFromCents(123456n)).toBe("$1,234.56")
    expect(usdFromCents(5n)).toBe("$0.05")
    expect(usdFromCents(0n)).toBe("$0.00")
  })

  it("signs a negative amount before the dollar sign", () => {
    expect(usdFromCents(-150n)).toBe("-$1.50")
  })
})

describe("usdBalance", () => {
  it("groups a balance string to two decimals, and keeps one that is not a number", () => {
    expect(usdBalance("1234.5")).toBe("$1,234.50")
    expect(usdBalance("n/a")).toBe("$n/a")
  })
})

describe("requestAmountLabel", () => {
  it("shows a fixed amount as grouped dollars, and no figure for an any-amount link", () => {
    expect(requestAmountLabel(1234.5)).toBe(usdBalance("1234.5"))
    expect(requestAmountLabel(0)).not.toMatch(/\$/)
  })
})
