// @vitest-environment node
import { describe, expect, it } from "vitest"
import { addMoneyNetworkSeconds, orderAddMoneyTokens } from "../../../src/flows/deposit/addMoney"

describe("orderAddMoneyTokens", () => {
  it("lists USDC, USDT, DAI and ETH first, then the rest as given", () => {
    const tokens = ["DAI", "WBTC", "ETH", "usdc", "LINK", "USDT"].map((symbol) => ({ symbol }))
    expect(orderAddMoneyTokens(tokens).map((t) => t.symbol)).toEqual([
      "usdc",
      "USDT",
      "DAI",
      "ETH",
      "WBTC",
      "LINK",
    ])
  })
})

describe("addMoneyNetworkSeconds", () => {
  it.each([
    ["the L1, from its slot grid", 1, 7, 420],
    ["the L1 while the grid is unread", 1, undefined, undefined],
    ["another network, which has no estimate", 8453, 7, undefined],
  ])("times %s", (_, chainId, minutes, seconds) => {
    expect(addMoneyNetworkSeconds(chainId, 1, minutes)).toBe(seconds)
  })
})
