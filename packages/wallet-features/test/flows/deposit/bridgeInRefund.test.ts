import { describe, expect, it } from "vitest"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import { bridgeInRefund } from "../../../src/flows/deposit/bridgeInRefund"

describe("bridgeInRefund", () => {
  const record = (bridged?: NonNullable<BridgeInRecord["bridged"]>) =>
    ({
      status: "refunded",
      symbol: "ETH",
      inputAmount: "500",
      inputDecimals: 18,
      ...(bridged && { bridged }),
    } as const)
  const weth = { symbol: "WETH", amount: "500", decimals: 18 }

  it.each([
    [
      "wrapped ether a native deposit sent, as the ETH sent",
      record({ ...weth, wrapped: true }),
      "ETH",
      false,
    ],
    ["the WETH an origin swap bridged, as another token", record(weth), "WETH", true],
    ["the coin sent where nothing was bridged", record(), "ETH", false],
  ])("returns %s", (_, r, symbol, other) => {
    expect(bridgeInRefund(r)).toEqual({ symbol, amount: 500n, decimals: 18, other })
  })
})
