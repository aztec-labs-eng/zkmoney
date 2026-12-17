/**
 * The chains a connected L1 wallet may sign on: the active L1, then the Across bridge's chains.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  createPublicClient,
  defineChain,
  http,
  type Chain,
  type PublicClient,
  type Transport,
} from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"

/** A chain the profile's Across bridge names: its id, its name and its RPC. */
export interface AcrossChainProfile {
  chainId: number
  name: string
  rpcUrl: string
}

/** Chains whose gas token is not ETH; a wallet adding the chain is told its native currency. */
const NATIVE: Record<number, { name: string; symbol: string }> = {
  137: { name: "POL", symbol: "POL" },
  80002: { name: "POL", symbol: "POL" },
  999: { name: "HYPE", symbol: "HYPE" },
  998: { name: "HYPE", symbol: "HYPE" },
  43114: { name: "Avalanche", symbol: "AVAX" },
  43113: { name: "Avalanche", symbol: "AVAX" },
  143: { name: "Monad", symbol: "MON" },
  10143: { name: "Monad", symbol: "MON" },
  9745: { name: "Plasma", symbol: "XPL" },
  9746: { name: "Plasma", symbol: "XPL" },
  56: { name: "BNB", symbol: "BNB" },
  97: { name: "BNB", symbol: "BNB" },
  // Fees in stablecoins: Tempo has no native token, ARC's is USDC.
  4217: { name: "USD", symbol: "USD" },
  5042: { name: "USDC", symbol: "USDC" },
  5042002: { name: "USDC", symbol: "USDC" },
}

/** Viem chain for an L1 chain id; unknown ids get a generic local-chain shape. */
export function l1ChainFor(chainId: number): Chain {
  switch (chainId) {
    case mainnet.id:
      return mainnet
    case sepolia.id:
      return sepolia
    case foundry.id:
      return foundry
    default:
      return { ...foundry, id: chainId, name: `Chain ${chainId}` }
  }
}

export function bridgeChainFor(chain: AcrossChainProfile): Chain {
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

/** The config's Across bridge. The wallet implements no other bridge provider. */
export function acrossBridge<B>(config: { features: { across?: B } }): B | undefined {
  return config.features.across
}

/** Every chain a connected wallet may be asked to sign on: the L1, then the bridge's. */
export function walletChains(config: {
  l1ChainId: number
  features: { across?: { chains: readonly AcrossChainProfile[] } }
}): {
  chains: [Chain, ...Chain[]]
  transports: Record<number, ReturnType<typeof http>>
} {
  const bridge = (acrossBridge(config)?.chains ?? []).map((chain) => ({
    chain: bridgeChainFor(chain),
    rpc: chain.rpcUrl,
  }))
  return {
    chains: [l1ChainFor(config.l1ChainId), ...bridge.map((b) => b.chain)],
    transports: Object.fromEntries(bridge.map((b) => [b.chain.id, http(b.rpc)])),
  }
}

/** `chainId` among the wallet's `chains`, else an L1. */
export function walletChainFor(chainId: number, chains: readonly Chain[]): Chain {
  return chains.find((chain) => chain.id === chainId) ?? l1ChainFor(chainId)
}

/** A bridge chain's public client, one per chain of `config`'s profile; an unlisted chain throws. */
export function bridgeChainClients(config: {
  features: { across?: { chains: readonly AcrossChainProfile[] } }
}): (chainId: number) => PublicClient<Transport, Chain> {
  const clients = new Map<number, PublicClient<Transport, Chain>>()
  return (chainId) => {
    let client = clients.get(chainId)
    if (!client) {
      const chain = acrossBridge(config)?.chains.find((c) => c.chainId === chainId)
      if (!chain) throw new WalletError("invariant", `No bridge chain ${chainId} to read`)
      client = createPublicClient({ chain: bridgeChainFor(chain), transport: http() })
      clients.set(chainId, client)
    }
    return client
  }
}
