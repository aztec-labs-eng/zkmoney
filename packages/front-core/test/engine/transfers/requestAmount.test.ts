import { describe, expect, it } from "vitest"
import { parseRequestAmount, typedAmountBucket } from "../../../src/engine/transfers/requestAmount"
import { normalizeAmountInput as decimalInput } from "../../../src/utils/amountInput"

describe("parseRequestAmount", () => {
  it("accepts positive amounts, with or without a $ prefix", () => {
    expect(parseRequestAmount("10")).toBe(10)
    expect(parseRequestAmount("$10.50")).toBe(10.5)
    expect(parseRequestAmount(" $3 ")).toBe(3)
  })

  it("rejects empty, zero, negative, and non-numeric input", () => {
    expect(parseRequestAmount("")).toBeNull()
    expect(parseRequestAmount("0")).toBeNull()
    expect(parseRequestAmount("-4")).toBeNull()
    expect(parseRequestAmount("ten")).toBeNull()
    expect(parseRequestAmount("$")).toBeNull()
  })

  it("rejects input that is only whitespace", () => {
    expect(parseRequestAmount("   ")).toBeNull()
    expect(parseRequestAmount("\t\n")).toBeNull()
  })

  it("reads a localized decimal separator and localized digits", () => {
    expect(parseRequestAmount("1,5")).toBe(1.5)
    expect(parseRequestAmount("$2,25")).toBe(2.25)
    expect(parseRequestAmount("٣٫٥")).toBe(3.5)
    expect(parseRequestAmount("１．５")).toBe(1.5)
  })
})

describe("request amount safety", () => {
  it.each(["1,000", "1,23e3", "1.001", "0x10", "Infinity", "9007199254740993"])(
    "rejects %s instead of changing its value",
    (input) => {
      expect(parseRequestAmount(input)).toBeNull()
      expect(parseRequestAmount(decimalInput(input))).toBeNull()
    },
  )
})

describe("typedAmountBucket", () => {
  it.each([
    ["", "any"],
    ["ten", "any"],
    ["0", "any"],
    ["$4.99", "<5"],
    ["3.333333", "<5"],
    ["999.99", "<1k"],
    ["1000", ">=1k"],
    ["9007199254740993", ">=1k"],
  ])("buckets %j as %s", (input, bucket) => {
    expect(typedAmountBucket(input)).toBe(bucket)
  })
})
