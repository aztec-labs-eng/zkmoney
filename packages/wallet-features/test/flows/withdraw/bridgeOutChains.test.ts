import { describe, expect, it } from "vitest"
import { zeroAddress } from "viem"
import { bridgeOutChains, bridgeOutDecimals } from "../../../src/flows/withdraw/bridgeOutQuote"

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
const L2_TOKEN = `0x${"0b".repeat(32)}`
const DAI_BRIDGE = "brg-dai-v6"
const chain = (chainId: number, name: string) => ({
  chainId,
  name,
  etaMinutes: 7,
  rpcUrl: "https://rpc.example",
  in: [],
  out: [
    { symbol: "USDC", address: BASE_USDC },
    { symbol: "USDT", address: `0x${"07".repeat(20)}` },
  ],
})
/** A config whose only field the reads take is its Across feature. */
const cfg = (chains = [chain(8453, "Base")]) =>
  ({
    features: {
      across: { apiUrl: "https://across.example", chains, oxide: { exit: "fea-across-v6" } },
    },
  } as never)
const burn = (bridgeId: string) => ({ bridgeId, l2Token: L2_TOKEN })

describe("bridgeOutChains", () => {
  it("keeps the tokens oxide's Across table delivers there, and drops chains it reaches none on", () => {
    const routes = bridgeOutChains(
      cfg([chain(8453, "Base"), chain(424242, "Nowhere")]),
      burn(DAI_BRIDGE),
      { eth: true },
    )
    expect(routes.map((r) => [r.provider, r.l2Token, r.chain.name])).toEqual([
      ["across", L2_TOKEN, "Base"],
    ])
    expect(routes[0]!.tokens.map((t) => t.symbol)).toEqual(["USDC", "USDT"])
  })

  it("lands ETH as the gas coin, and skips an asset it does not know", () => {
    const base = chain(8453, "Base")
    const out = [
      { symbol: "ETH", native: true as const },
      { symbol: "WBTC", address: `0x${"0c".repeat(20)}` },
      ...base.out,
    ]
    const routes = bridgeOutChains(cfg([{ ...base, out }] as never), burn(DAI_BRIDGE), {
      eth: true,
    })
    expect(routes[0]!.tokens).toEqual([
      { symbol: "ETH", address: zeroAddress },
      { symbol: "USDC", address: BASE_USDC },
      { symbol: "USDT", address: `0x${"07".repeat(20)}` },
    ])
  })

  it.each([
    ["an executor without the swap to WETH", 8453, { eth: false }],
    ["a chain whose gas coin is not ETH", 137, { eth: true }],
  ])("offers no ETH for %s", (_name, chainId, offers) => {
    const out = [
      { symbol: "ETH", native: true as const },
      { symbol: "USDC", address: BASE_USDC },
    ]
    const routes = bridgeOutChains(
      cfg([{ ...chain(chainId, "Chain"), out }] as never),
      burn(DAI_BRIDGE),
      offers,
    )
    expect(routes[0]!.tokens.map((t) => t.symbol)).toEqual(["USDC"])
  })
})

describe("bridgeOutDecimals", () => {
  it.each([
    ["USDC", 8453, 6],
    ["USDC", 56, 18],
    ["USDT", 56, 18],
    ["ETH", 42161, 18],
  ] as const)("lands %s on chain %i in %i decimals", (token, chainId, decimals) => {
    expect(bridgeOutDecimals(token, chainId)).toBe(decimals)
  })
})
