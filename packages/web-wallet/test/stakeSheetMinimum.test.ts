import { describe, expect, it } from "vitest"
import { minimumAssets } from "../src/features/staking/stakingFormat"

const ONE = 10n ** 18n

describe("minimumAssets", () => {
  it("prices the share floor at the quote's share price", () => {
    expect(
      minimumAssets({ shares: 1_000n * ONE, assets: 2_000n * ONE, minShares: 985n * ONE }),
    ).toBe(1_970n * ONE)
  })

  it("is zero for a quote that mints nothing", () => {
    expect(minimumAssets({ shares: 0n, assets: 0n, minShares: 0n })).toBe(0n)
  })
})
