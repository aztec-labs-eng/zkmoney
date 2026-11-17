// @vitest-environment node
import { describe, expect, it } from "vitest"
import { coinPricing } from "../../src/engine/coinPricing"

const coins = [{ symbol: "USDC" }, { symbol: "USDT" }, { symbol: "DAI" }]

describe("coinPricing", () => {
  it("values the L1 deposit coins at a nominal dollar on any chain", () => {
    expect(coins.every((c) => coinPricing(coins, c.symbol) === "nominal")).toBe(true)
  })

  it("prices ETH and WETH with the ETH feed, and another gas coin not at all", () => {
    expect(coinPricing(coins, "ETH")).toBe("eth")
    expect(coinPricing(coins, "WETH")).toBe("eth")
    expect(coinPricing(coins, "HYPE")).toBeUndefined()
  })
})
