import { describe, expect, it } from "vitest"
import {
  donationDecimals,
  donationMaxAtomic,
  otherAtomic,
  wholeDollars,
} from "../../src/donate/donationAmounts"

const dai = (dollars: bigint) => dollars * 10n ** 18n

describe("donation amounts", () => {
  it("caps a donation at the limit less its fee, in whole dollars", () => {
    expect(donationMaxAtomic(dai(5000n), dai(1n) / 2n, 18)).toBe(dai(4999n))
    expect(donationMaxAtomic(undefined, 1n, 18)).toBeUndefined()
    expect(donationMaxAtomic(dai(5000n), undefined, 18)).toBeUndefined()
  })

  it("reads whole dollars only, in the token's decimals", () => {
    expect(wholeDollars("100")).toBe(100n)
    expect(wholeDollars("1.5")).toBeUndefined()
    expect(wholeDollars("0")).toBeUndefined()
    expect(wholeDollars("1234567")).toBeUndefined()
    expect(otherAtomic("25", 6)).toBe(25_000_000n)
  })

  it("takes the withdrawal token's decimals from the deployment once it is read", () => {
    expect(donationDecimals({ status: "pending", refreshing: true })).toBeUndefined()
    const tuple = { l2TokenImmutables: { decimals: 6 } } as never
    expect(donationDecimals({ status: "ready", value: tuple, refreshing: false })).toBe(6)
  })
})
