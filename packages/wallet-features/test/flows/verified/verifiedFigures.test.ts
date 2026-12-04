/** What the accounts hold together, and the Verified balance in Main's units. */
import { describe, expect, it } from "vitest"
import {
  selectTotal,
  selectVerifiedShown,
  verifiedAtMainDecimals,
} from "../../../src/flows/verified/verifiedFigures"

describe("selectTotal", () => {
  it("adds the figures once each is read", () => {
    expect(selectTotal([5n, 0n, 7n])).toBe(12n)
  })

  it("is unknown while a figure is unread", () => {
    expect(selectTotal([5n, undefined])).toBeUndefined()
  })
})

describe("selectVerifiedShown", () => {
  const line = { token: "0x1", atomic: 250n, decimals: 18 }

  it("counts the funds on their way in the balance", () => {
    expect(selectVerifiedShown(line, 50n)).toEqual({ ...line, atomic: 300n })
  })

  it("stays unknown while the balance is unread, whatever is on its way", () => {
    expect(selectVerifiedShown({ ...line, atomic: undefined }, 50n)?.atomic).toBeUndefined()
  })

  it("is no account for a wallet with no line", () => {
    expect(selectVerifiedShown(null, 50n)).toBeNull()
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
