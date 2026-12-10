import { UnsupportedAssetError } from "@kohaku-eth/plugins"
import type { SipaRow } from "@obsidion/front-core/headless"
import type { PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import { bridgeIn, type AcrossFeature } from "../src/crossChain"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as const
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const
const BASE_WETH = "0x4200000000000000000000000000000000000006" as const

const across = {
  apiUrl: "https://app.across.to/api",
  oxide: {},
  chains: [
    {
      chainId: 8453,
      name: "Base",
      etaMinutes: 2,
      rpcUrl: "https://mainnet.base.org",
      in: [
        { symbol: "USDC", address: BASE_USDC },
        { symbol: "WETH", address: BASE_WETH },
        { symbol: "ETH", native: true },
      ],
      contracts: [],
    },
  ],
} as unknown as AcrossFeature

const rows = [
  {
    portal: "0x0000000000000000000000000000000000000001",
    l2Token: "0x01",
    token: { address: DAI, symbol: "DAI", decimals: 18 },
    swapped: [{ address: USDC, symbol: "USDC", decimals: 6 }],
    intents: ["deposit"],
  },
] as unknown as SipaRow[]

const deps = {
  across,
  network: { fetch: () => Promise.reject(new Error("no request expected")) },
  l1: {} as PublicClient,
  l1ChainId: 1,
  rows,
}

describe("bridgeIn", () => {
  it("lands a listed origin token on the L1 token of its symbol that the deployment takes", () => {
    const route = bridgeIn(deps, { __type: "erc20", contract: BASE_USDC, chainId: 8453 })
    expect(route.row.token.symbol).toBe("DAI")
  })

  it("refuses a chain or a token the profile's Across routes do not list", () => {
    for (const asset of [
      { __type: "erc20" as const, contract: BASE_USDC, chainId: 10 },
      { __type: "erc20" as const, contract: DAI, chainId: 8453 },
      { __type: "erc20" as const, contract: BASE_WETH, chainId: 8453 },
    ]) {
      expect(() => bridgeIn(deps, asset)).toThrow(UnsupportedAssetError)
    }
  })
})
