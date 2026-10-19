import { describe, expect, it } from "vitest"
import { checkAmount, formatAmount } from "../src/lib/limits"

describe("checkAmount", () => {
  it("parses into the token's subunits", () => {
    expect(checkAmount("250", "USDC")).toEqual({ ok: true, raw: 250_000_000n })
    expect(checkAmount("1,000.5", "USDT")).toEqual({ ok: true, raw: 1_000_500_000n })
    expect(checkAmount("12.5", "DAI")).toEqual({ ok: true, raw: 12_500_000_000_000_000_000n })
  })

  it("applies the deposit fee floor and the per-deposit cap", () => {
    expect(checkAmount("0.35", "USDC")).toEqual({ ok: false, reason: "too-small" })
    expect(checkAmount("0.36", "USDC")).toMatchObject({ ok: true })
    expect(checkAmount("2500", "USDC")).toMatchObject({ ok: true })
    expect(checkAmount("2500.01", "USDC")).toEqual({ ok: false, reason: "over-cap" })
  })

  it("rejects junk without throwing", () => {
    expect(checkAmount("", "USDC")).toEqual({ ok: false, reason: "empty" })
    expect(checkAmount("abc", "USDC")).toEqual({ ok: false, reason: "invalid" })
    expect(checkAmount(".", "USDC")).toEqual({ ok: false, reason: "invalid" })
    expect(checkAmount("1e3", "USDC")).toEqual({ ok: false, reason: "invalid" })
  })
})

describe("formatAmount", () => {
  it("trims trailing zeros and groups thousands", () => {
    expect(formatAmount(249_650_000n, "USDC")).toBe("249.65")
    expect(formatAmount(1_000_000_000n, "USDC")).toBe("1,000")
    expect(formatAmount(57_543n, "USDC", 4)).toBe("0.0575")
    expect(formatAmount(12_500_000_000_000_000_000n, "DAI")).toBe("12.5")
  })
})
