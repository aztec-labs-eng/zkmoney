// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  depositTermsSplit,
  type DepositTerms,
} from "../../../../src/ui/deposit/DepositTermsRows/DepositTermsRows"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const terms = (patch: Partial<DepositTerms>): DepositTerms => ({
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  kind: "earned_tag",
  ...patch,
})

describe("depositTermsSplit", () => {
  const earned = { fee: dai(0.5), total: dai(5) }

  it("prices a free schedule's tag at nothing and gives its whole fee to network funding", () => {
    expect(depositTermsSplit(terms(earned))).toEqual({
      price: 0n,
      funding: dai(0.5),
      opening: dai(4.5),
    })
  })

  it("leaves the price and the opening balance unknown until the fee is read", () => {
    expect(depositTermsSplit(terms({ ...earned, fee: undefined }))).toEqual({
      price: undefined,
      funding: dai(0.5),
      opening: undefined,
    })
  })

  it("prices a standard schedule's tag at its fee less the 0.50 of network funding", () => {
    const standard = terms({ kind: "standard", fee: dai(4.25), total: dai(10) })
    expect(depositTermsSplit(standard)).toEqual({
      price: dai(3.75),
      funding: dai(0.5),
      opening: dai(5.75),
    })
  })
})
