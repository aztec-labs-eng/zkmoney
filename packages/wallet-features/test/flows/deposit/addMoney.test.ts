// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  addMoneyNetworkMinutes,
  coinPicked,
  orderAddMoneyTokens,
} from "../../../src/flows/deposit/addMoney"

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

describe("addMoneyNetworkMinutes", () => {
  it.each([
    ["the L1, from its slot grid", undefined, 7, 7],
    ["the L1 while the grid is unread", undefined, undefined, undefined],
    ["a bridged network, its bridge time added to the L1's", { etaMinutes: 2 }, 7, 9],
    ["a bridged network while the grid is unread", { etaMinutes: 2 }, undefined, undefined],
  ])("times %s", (_, bridged, minutes, expected) => {
    expect(addMoneyNetworkMinutes(bridged, minutes)).toBe(expected)
  })
})

describe("coinPicked", () => {
  const L1 = 1
  const investCoins = [{ asset: { id: "eth" }, coin: { symbol: "ETH" } }]

  it.each([
    [L1, "USDC", { coin: "usdc", network: "ethereum", asset: "main" }],
    [L1, "WETH", { coin: "weth", network: "ethereum", asset: "main" }],
    [L1, "ETH", { coin: "eth", network: "ethereum", asset: "eth" }],
    [8453, "ETH", { coin: "eth", network: "other", asset: "main" }],
    [L1, "WBTC", { coin: "other", network: "ethereum", asset: "main" }],
    [42161, "USDC.e", { coin: "other", network: "other", asset: "main" }],
  ])("reports chain %i's %s as %o", (chainId, symbol, props) => {
    expect(coinPicked({ chainId, symbol }, L1, investCoins)).toEqual(props)
  })
})
