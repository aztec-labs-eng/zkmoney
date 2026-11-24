// @vitest-environment node
import { describe, expect, it } from "vitest"
import { spottedFunds } from "@obsidion/wallet-features/deposit/DepositScreen/spottedFunds"
import { mainnetTokens } from "../../support/depositTokens"

const { offered } = mainnetTokens()
const coin = (symbol: string) => offered.find((c) => c.symbol === symbol)!

describe("spottedFunds", () => {
  it("shows funds in the coin that arrived when it is not the one picked", () => {
    const spotted = spottedFunds(offered, coin("DAI"), 50n * 10n ** 18n, "USDC")
    expect(spotted.coin.symbol).toBe("USDC")
    expect(spotted.coin.swapped).toBe(true)
    expect(spotted.funded).toBe(50n * 10n ** 6n)
  })

  it("keeps the picked coin until the rail names the coin that arrived", () => {
    const spotted = spottedFunds(offered, coin("USDC"), 50n * 10n ** 6n, undefined)
    expect(spotted).toEqual({ coin: coin("USDC"), funded: 50n * 10n ** 6n })
  })
})
