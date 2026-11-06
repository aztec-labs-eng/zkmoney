import { describe, expect, it } from "vitest"
import type { ConfigBridge } from "@obsidion/config-client"
import {
  bridgeFeeUsd,
  bridgeRoutes,
  bridgeUsdValue,
  firstDepositNetwork,
  preferredBridgeChain,
} from "../../../src/features/deposit/bridgeChains"
import type { DepositTokenOption } from "../../../src/features/sipa/loadDepositFacts"

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
type Chain = ConfigBridge["chains"][number]
const chain = (chainId: number, name: string, inTokens: Chain["in"]): Chain =>
  ({ chainId, name, etaMinutes: 2, rpcUrl: "https://rpc", in: inTokens, out: [] } as Chain)

describe("preferredBridgeChain", () => {
  it("opens on the profile's first chain that is not the L1", () => {
    const ethereum = { chainId: 1 }
    const base = { chainId: 8453 }
    const hyper = { chainId: 999 }
    expect(preferredBridgeChain([base, hyper], 1)).toBe(base)
    expect(preferredBridgeChain([ethereum, hyper, base], 1)).toBe(hyper)
    expect(preferredBridgeChain([ethereum], 1)).toBeUndefined()
    expect(preferredBridgeChain([], 1)).toBeUndefined()
  })
})

describe("firstDepositNetwork", () => {
  const L1 = 1
  const networks = [{ chainId: L1 }, { chainId: 8453 }, { chainId: 42161 }]
  const first = (over: Partial<Parameters<typeof firstDepositNetwork>[0]>) =>
    firstDepositNetwork({ networks, l1ChainId: L1, ...over })

  it("opens a wallet's flow on the wallet's chain over the remembered one", () => {
    expect(first({ intent: "wallet", walletChainId: 42161, lastNetwork: 8453 })).toBe(42161)
    expect(first({ intent: "wallet", walletChainId: L1, lastNetwork: 8453 })).toBe(L1)
  })

  it("falls back to the remembered, then the preferred chain when the wallet's is not offered", () => {
    expect(first({ intent: "wallet", walletChainId: 10, lastNetwork: 42161 })).toBe(42161)
    expect(first({ intent: "wallet", walletChainId: 10 })).toBe(8453)
  })

  it("keeps an address on the L1 and a bridge off it, whatever the wallet's chain", () => {
    expect(first({ intent: "address", walletChainId: 8453, lastNetwork: 8453 })).toBe(L1)
    expect(first({ intent: "bridge", walletChainId: 42161, lastNetwork: L1 })).toBe(8453)
  })
})

describe("bridgeUsdValue", () => {
  // 10.5 USDC in, 0.5 fee, 10 sent lands as 10 DAI (18 decimals).
  const quote = { inputAmount: 10_500_000n, fee: 500_000n, outputAmount: 10n * 10n ** 18n }

  it("prices origin units at the quote's own rate", () => {
    expect(bridgeUsdValue(quote, 500_000n, 18)).toBe("0.5")
    expect(bridgeUsdValue(quote, 10_500_000n, 18)).toBe("10.5")
  })

  it("prices nothing when the fee takes the whole input", () => {
    expect(bridgeUsdValue({ ...quote, fee: quote.inputAmount }, 1n, 18)).toBeUndefined()
  })
})

describe("bridgeFeeUsd", () => {
  const quote = { inputAmount: 2_000_000n, fee: 1_000_000n, outputAmount: 3_000_000n }

  it("takes the provider's dollar price over the quote's rate", () => {
    expect(bridgeFeeUsd({ ...quote, feeUsd: "0.98" }, 6)).toBe("0.98")
  })

  it("falls back to the quote's rate into the landing coin", () => {
    expect(bridgeFeeUsd(quote, 6)).toBe("3")
  })
})

describe("bridgeRoutes", () => {
  const landing = { symbol: "USDC" } as DepositTokenOption
  const bridge = {
    provider: "across",
    apiUrl: "https://a",
    chains: [
      chain(8453, "Base", [
        { symbol: "USDC", address: USDC },
        { symbol: "ETH", native: true },
      ]),
      chain(10, "Optimism", [{ symbol: "USDC", address: USDC, comingSoon: true }]),
      chain(42161, "Arbitrum", [
        { symbol: "ETH", native: true, comingSoon: true },
        { symbol: "USDC", address: USDC },
      ]),
    ],
  } as ConfigBridge

  it("lists the chains with a token to bridge now, in profile order, every token kept", () => {
    const routes = bridgeRoutes(bridge, landing)
    expect(routes.map((r) => r.chain.name)).toEqual(["Base", "Arbitrum"])
    expect(routes[1]!.tokens.map((t) => t.symbol)).toEqual(["ETH", "USDC"])
  })

  it("lists none without a landing coin", () => {
    expect(bridgeRoutes(bridge, undefined)).toEqual([])
  })
})
