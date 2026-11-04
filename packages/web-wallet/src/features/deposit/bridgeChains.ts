import {
  createPublicClient,
  defineChain,
  erc20Abi,
  http,
  isAddressEqual,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Chain,
  type PublicClient,
  zeroAddress,
} from "viem"
import {
  acrossFillIn,
  AcrossBridgeIn,
  createBridgeIn,
  type BridgeInDepositLookup,
  type BridgeInProvider,
  type FillReader,
  type OriginChain,
} from "@obsidion/front-core"
import type { ConfigBridge, ConfigBridgeChain } from "@obsidion/config-client"
import { foundry, mainnet, sepolia } from "viem/chains"
import { getConfig, l1ChainFor } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { isDemoMode } from "../../dev/demoFlag"
import type { DepositTokenOption } from "../sipa/loadDepositFacts"

const L1_CHAIN_IDS = new Set<number>([mainnet.id, sepolia.id, foundry.id])

/** Chains whose gas token is not ETH; a wallet adding the chain is told its native currency. */
const NATIVE: Record<number, { name: string; symbol: string }> = {
  137: { name: "POL", symbol: "POL" },
  80002: { name: "POL", symbol: "POL" },
  999: { name: "HYPE", symbol: "HYPE" },
  998: { name: "HYPE", symbol: "HYPE" },
}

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

export type OriginToken = ConfigBridgeChain["in"][number]

/** A chain a wallet can bridge in from, with the tokens it lists there. */
export interface BridgeRoute {
  chain: ConfigBridgeChain
  tokens: OriginToken[]
}

/** The token's contract; a chain's gas token is the zero address, as Across takes it. */
export const tokenAddress = (token: OriginToken): Address =>
  "address" in token ? (token.address as Address) : zeroAddress

export const isNativeToken = (address: Address) => isAddressEqual(address, zeroAddress)

/**
 * The chains a bridge-in can start from, in profile order: a chain lists its tokens, its gas token
 * among them, and needs one it can bridge now. None when no L1 coin is the landing one.
 */
export function bridgeRoutes(bridge: ConfigBridge, landing: DepositTokenOption | undefined) {
  if (!landing) return []
  return bridge.chains
    .map((chain) => ({
      chain,
      tokens: chain.in,
    }))
    .filter((route) => route.tokens.some((t) => !t.comingSoon))
}

/** The L1 coin every bridge-in lands as: the one the sweep deposits unswapped. */
export const bridgeLanding = (coins: DepositTokenOption[]) =>
  coins.find((c) => !c.swapped && c.address.toLowerCase() === c.settlesIn.toLowerCase())

/** The profile's bridge, where this build can bridge in with its provider. */
/** Where bridging opens: Hyperliquid when the profile offers it, else the first chain. */
export const preferredBridgeChain = <T extends { name: string }>(chains: readonly T[]) =>
  chains.find((chain) => /hyper/i.test(chain.name)) ?? chains[0]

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
    provider ??= createBridgeIn({
      provider: "fake",
      fill: async (hash) => (hash === DEMO_PENDING_BRIDGE_IN ? undefined : DEMO_FILL),
    })
    return provider
  }
  provider ??= createBridgeIn({ provider: "across", apiUrl: bridge.apiUrl })
  return provider
}
/** Origin-chain reads on `chains`' RPCs. A chain not listed cannot be read. */
export function originChainReader(chains: () => readonly ConfigBridgeChain[]): OriginChain {
  const readers = new Map<number, PublicClient>()
  const on = (chainId: number) => {
    const chain = chains().find((c) => c.chainId === chainId)
    if (!chain) throw new Error(`No bridge chain ${chainId} to read`)
    let reader = readers.get(chainId)
    if (!reader) {
      reader = createPublicClient({ chain: bridgeChainFor(chain), transport: http() })
      readers.set(chainId, reader)
    }
    return reader
  }
  return {
    async receipt(chainId, hash) {
      try {
        return (await on(chainId).getTransactionReceipt({ hash })).status
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError) return undefined
        throw e
      }
    },
    async nonce(chainId, hash) {
      try {
        return (await on(chainId).getTransaction({ hash })).nonce
      } catch (e) {
        if (e instanceof TransactionNotFoundError) return undefined
        throw e
      }
    },
    async head(chainId) {
      const block = await on(chainId).getBlock({ blockTag: "latest" })
      return { number: block.number, time: Number(block.timestamp) * 1000 }
    },
    minedCount: (chainId, address, blockNumber) =>
      on(chainId).getTransactionCount(
        blockNumber === undefined ? { address, blockTag: "latest" } : { address, blockNumber },
      ),
    async minedIn(chainId, blockNumber, from, nonce) {
      const block = await on(chainId).getBlock({ blockNumber, includeTransactions: true })
      const tx = block.transactions.find(
        (t) => t.from.toLowerCase() === from.toLowerCase() && t.nonce === nonce,
      )
      return tx && { hash: tx.hash, to: tx.to, input: tx.input }
    },
    async token(chainId, address) {
      const read = { address, abi: erc20Abi } as const
      const [symbol, decimals] = await Promise.all([
        on(chainId).readContract({ ...read, functionName: "symbol" }),
        on(chainId).readContract({ ...read, functionName: "decimals" }),
      ])
      return { symbol, decimals }
    },
  }
}

const profileOrigin = originChainReader(() => profileBridge()?.chains ?? [])
/** The session tracker's origin reads; the dev demo's bridge-ins have no origin call. */
export const bridgeOriginChain: OriginChain = {
  ...profileOrigin,
  receipt: (chainId, hash) =>
    import.meta.env.DEV && isDemoMode()
      ? Promise.resolve(undefined)
      : profileOrigin.receipt(chainId, hash),
}

let deposits: AcrossBridgeIn | undefined
/** The profile's Across deposits by id; none in the dev demo. */
export function bridgeInDeposits(): BridgeInDepositLookup | undefined {
  const bridge = profileBridge()
  if (bridge?.provider !== "across" || (import.meta.env.DEV && isDemoMode())) return undefined
  deposits ??= new AcrossBridgeIn(bridge.apiUrl)
  return deposits
}

/** The symbol the profile lists for `token` on bridge chain `chainId`. */
export function listedBridgeSymbol(chainId: number, token: Address): string | undefined {
  const chain = profileBridge()?.chains.find((c) => c.chainId === chainId)
  return chain?.in.find((t) => isAddressEqual(tokenAddress(t), token))?.symbol
}

/** Reads bridge fills from funding receipts on `client`'s L1. */
export function fillReader(client: Pick<PublicClient, "getTransactionReceipt">): FillReader {
  return {
    fill: async (hash, recipient) =>
      acrossFillIn((await client.getTransactionReceipt({ hash })).logs, recipient),
  }
}

let l1Fills: FillReader | undefined
/** Bridge fills on the profile's L1. */
export const bridgeFills: FillReader = {
  fill: (hash, recipient) =>
    (l1Fills ??= fillReader(l1PublicClient(getConfig()))).fill(hash, recipient),
}

const DEMO_FILL = `0x${"d".repeat(64)}` as const
/** The demo's seeded bridge-in that never fills, so its pending row stays. */
export const DEMO_PENDING_BRIDGE_IN = `0x${"b1".repeat(32)}` as const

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
