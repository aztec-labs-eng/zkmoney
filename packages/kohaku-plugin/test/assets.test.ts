import { UnsupportedAssetError } from "@kohaku-eth/plugins"
import type { SipaRow } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { rowOf, shieldRouteOf } from "../src/assets"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const row = (token: string, swapped: string[], intents: SipaRow["intents"]): SipaRow => ({
  portal: "0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042",
  l2Token: `0x${"11".repeat(32)}`,
  token: { address: token as `0x${string}`, symbol: "T", decimals: 18 },
  swapped: swapped.map((address) => ({
    address: address as `0x${string}`,
    symbol: "S",
    decimals: 6,
  })),
  intents,
})
const rows = [row(DAI, [USDC], ["deposit", "registration"]), row(SUSDS, [], ["registration"])]
const erc20 = (contract: string) => ({
  __type: "erc20" as const,
  contract: contract as `0x${string}`,
})

describe("assets", () => {
  it("takes a row's own token and the tokens it swaps in, whatever the address case", () => {
    expect(shieldRouteOf(rows, erc20(DAI.toLowerCase())).row.token.address).toBe(DAI)
    expect(shieldRouteOf(rows, erc20(USDC)).token).toBe(USDC)
  })

  it("refuses ETH, an unknown token, and a row that settles no deposits", () => {
    expect(() => shieldRouteOf(rows, { __type: "native" })).toThrow(UnsupportedAssetError)
    expect(() => shieldRouteOf(rows, erc20(`0x${"22".repeat(20)}`))).toThrow(UnsupportedAssetError)
    expect(() => shieldRouteOf(rows, erc20(SUSDS))).toThrow(UnsupportedAssetError)
  })

  it("reads balances on row tokens only", () => {
    expect(rowOf(rows, erc20(SUSDS)).token.address).toBe(SUSDS)
    expect(() => rowOf(rows, erc20(USDC))).toThrow(UnsupportedAssetError)
  })
})
