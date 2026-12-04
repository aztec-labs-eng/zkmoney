/** What the accounts hold together, and the Verified balance in Main's units. */
import { describe, expect, it } from "vitest"
import { selectTotal, verifiedAtMainDecimals } from "../../../src/flows/verified/verifiedFigures"

describe("selectTotal", () => {
  it("adds the figures once each is read", () => {
    expect(selectTotal([5n, 0n, 7n])).toBe(12n)
  })

  it("is unknown while a figure is unread", () => {
    expect(selectTotal([5n, undefined])).toBeUndefined()
  })
})

describe("verifiedAtMainDecimals", () => {
  it("counts a six-decimal token in Main's eighteen", () => {
    expect(verifiedAtMainDecimals({ token: "0x1", atomic: 2_500_000n, decimals: 6 })).toBe(
      2_500_000_000_000_000_000n,
    )
  })

  it("is unknown while the balance is unread", () => {
    expect(
      verifiedAtMainDecimals({ token: "0x1", atomic: undefined, decimals: 18 }),
    ).toBeUndefined()
  })
})
