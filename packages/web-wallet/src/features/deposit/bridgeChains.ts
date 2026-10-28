import { defineChain, http, type Chain } from "viem"
import { createBridgeIn, type BridgeInProvider } from "@obsidion/front-core"
import type { ConfigBridge, ConfigBridgeChain } from "@obsidion/config-client"
import { foundry, mainnet, sepolia } from "viem/chains"
import { getConfig, l1ChainFor } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"

const L1_CHAIN_IDS = new Set<number>([mainnet.id, sepolia.id, foundry.id])

/** Chains whose gas token is not ETH; a wallet adding the chain is told its native currency. */
const NATIVE: Record<number, { name: string; symbol: string }> = {
  137: { name: "POL", symbol: "POL" },
  80002: { name: "POL", symbol: "POL" },
  999: { name: "HYPE", symbol: "HYPE" },
  998: { name: "HYPE", symbol: "HYPE" },
}

const TOKEN_NAMES: Record<string, string> = { DAI: "Dai", USDC: "USD Coin", USDT: "Tether USD" }

/** A token's full name, or its symbol where the wallet has none. */
export const tokenName = (symbol: string): string => TOKEN_NAMES[symbol] ?? symbol

export function bridgeChainFor(chain: ConfigBridgeChain): Chain {
  return defineChain({
    id: chain.chainId,
    name: chain.name,
    nativeCurrency: {
      decimals: 18,
      ...(NATIVE[chain.chainId] ?? { name: "Ether", symbol: "ETH" }),
    },
    rpcUrls: { default: { http: [chain.rpcUrl] } },
  })
}

/** The profile's bridge, where this build can bridge in with its provider. */
export function profileBridge(): ConfigBridge | undefined {
  const bridge = getConfig().bridge
  return bridge?.provider === "across" ? bridge : undefined
}

let provider: BridgeInProvider | undefined
export function bridgeInProvider(): BridgeInProvider | undefined {
  const bridge = profileBridge()
  if (!bridge || bridge.provider !== "across") return undefined
  // Dev demo: quotes and fills with no provider behind them.
  if (import.meta.env.DEV && isDemoMode()) {
    provider ??= createBridgeIn({ provider: "fake", fill: async () => DEMO_FILL })
    return provider
  }
  provider ??= createBridgeIn({ provider: "across", apiUrl: bridge.apiUrl })
  return provider
}
const DEMO_FILL = `0x${"d".repeat(64)}` as const

/** Every chain a connected wallet may be asked to sign on: the L1, then the bridge's. */
export function walletChains(): {
  chains: [Chain, ...Chain[]]
  transports: Record<number, ReturnType<typeof http>>
} {
  const config = getConfig()
  const bridge = (profileBridge()?.chains ?? []).map((chain) => ({
    chain: bridgeChainFor(chain),
    rpc: chain.rpcUrl,
  }))
  return {
    chains: [l1ChainFor(config.l1ChainId), ...bridge.map((b) => b.chain)],
    transports: Object.fromEntries(bridge.map((b) => [b.chain.id, http(b.rpc)])),
  }
}

/** An L1 needs no profile; a bridge chain is the profile's. */
export function walletChainFor(chainId: number): Chain {
  const bridge = L1_CHAIN_IDS.has(chainId)
    ? undefined
    : profileBridge()?.chains.find((chain) => chain.chainId === chainId)
  return bridge ? bridgeChainFor(bridge) : l1ChainFor(chainId)
}
