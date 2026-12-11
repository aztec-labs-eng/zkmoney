import { describe, expect, it } from "vitest"
import {
  amountBucket,
  requestAmountBucket,
  typedAmountBucket,
} from "../../../src/engine/page/amountBucket"

const atomic = (human: string, decimals: number): bigint => {
  const [int, frac = ""] = human.split(".")
  return BigInt(int + frac.padEnd(decimals, "0"))
}

describe("amountBucket", () => {
  it("buckets on ladder boundaries in atomic units (6 decimals)", () => {
    expect(amountBucket(atomic("0", 6), 6)).toBe("<5")
    expect(amountBucket(atomic("4.99", 6), 6)).toBe("<5")
    expect(amountBucket(atomic("5", 6), 6)).toBe("<10")
    expect(amountBucket(atomic("9.999999", 6), 6)).toBe("<10")
    expect(amountBucket(atomic("49.999999", 6), 6)).toBe("<50")
    expect(amountBucket(atomic("99.999999", 6), 6)).toBe("<100")
    expect(amountBucket(atomic("499.99", 6), 6)).toBe("<500")
    expect(amountBucket(atomic("999.99", 6), 6)).toBe("<1k")
    expect(amountBucket(atomic("1000", 6), 6)).toBe(">=1k")
  })

  it("stays exact with 18 decimals beyond Number.MAX_SAFE_INTEGER", () => {
    // 999.999999999999999999 — float math would round this to 1000.
    expect(amountBucket(10n ** 21n - 1n, 18)).toBe("<1k")
    expect(amountBucket(10n ** 21n, 18)).toBe(">=1k")
    expect(amountBucket(atomic("4.999999999999999999", 18), 18)).toBe("<5")
  })
})

describe("requestAmountBucket", () => {
  it("reports any-amount links as 'any' and buckets the rest", () => {
    expect(requestAmountBucket(0n, 18)).toBe("any")
    expect(requestAmountBucket(atomic("3", 6), 6)).toBe("<5")
    expect(requestAmountBucket(atomic("2000", 18), 18)).toBe(">=1k")
  })
})

describe("typedAmountBucket", () => {
  it("reports a blank or unreadable typed amount as 'any' and buckets the rest", () => {
    expect(typedAmountBucket(0)).toBe("any")
    expect(typedAmountBucket(Number.NaN)).toBe("any")
    expect(typedAmountBucket(3)).toBe("<5")
    expect(typedAmountBucket(2000)).toBe(">=1k")
  })
})
