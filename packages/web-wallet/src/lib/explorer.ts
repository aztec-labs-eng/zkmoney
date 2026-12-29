import { l2ExplorerTxEffectsBase } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

/**
 * Public explorers, each with the name it goes by: the L1s and the bridge chains, in and out. Local
 * anvil has none.
 */
const EXPLORERS: Record<number, { origin: string; name: string }> = {
  1: { origin: "https://etherscan.io", name: "Etherscan" },
  11155111: { origin: "https://sepolia.etherscan.io", name: "Etherscan" },
  8453: { origin: "https://basescan.org", name: "BaseScan" },
  42161: { origin: "https://arbiscan.io", name: "Arbiscan" },
  10: { origin: "https://optimistic.etherscan.io", name: "OP Mainnet Etherscan" },
  137: { origin: "https://polygonscan.com", name: "PolygonScan" },
  999: { origin: "https://hyperevmscan.io", name: "HyperEVMScan" },
  59144: { origin: "https://lineascan.build", name: "LineaScan" },
  130: { origin: "https://uniscan.xyz", name: "Uniscan" },
  57073: { origin: "https://explorer.inkonchain.com", name: "Ink Explorer" },
  480: { origin: "https://worldchain-mainnet-explorer.alchemy.com", name: "World Chain Explorer" },
  324: { origin: "https://explorer.zksync.io", name: "ZKsync Explorer" },
  43114: { origin: "https://snowscan.xyz", name: "SnowScan" },
  143: { origin: "https://monadvision.com", name: "MonadVision" },
  9745: { origin: "https://plasmascan.to", name: "Plasmascan" },
  4326: { origin: "https://megaeth.blockscout.com", name: "MegaETH Explorer" },
  56: { origin: "https://bscscan.com", name: "BscScan" },
  1868: { origin: "https://soneium.blockscout.com", name: "Soneium Explorer" },
  4217: { origin: "https://explore.mainnet.tempo.xyz", name: "Tempo Explorer" },
  4663: { origin: "https://robinhoodchain.blockscout.com", name: "Robinhood Chain Explorer" },
  5042: { origin: "https://explorer.arc.io", name: "Arc Explorer" },
}

const explorerOrigin = (chainId: number): string | null => EXPLORERS[chainId]?.origin ?? null

/** The name a chain's explorer goes by, such as BaseScan; undefined where it has none. */
export const explorerName = (chainId: number): string | undefined => EXPLORERS[chainId]?.name

/** A tx link, or null on chains with no public explorer (local anvil). */
export function l1TxUrl(chainId: number, txHash: string): string | null {
  const origin = explorerOrigin(chainId)
  return origin ? `${origin}/tx/${txHash}` : null
}

/** An address link, or null on chains with no public explorer. */
export function l1AddressUrl(chainId: number, address: string): string | null {
  const origin = explorerOrigin(chainId)
  return origin ? `${origin}/address/${address}` : null
}

/**
 * A tx link on a bridge chain, a bridge-in's origin or a bridge-out's destination; undefined where
 * the chain has no listed explorer.
 */
export const chainTxUrl = (chainId: number, txHash: string) => l1TxUrl(chainId, txHash) ?? undefined

/** An address link on a bridge chain; undefined where the chain has no listed explorer. */
export const chainAddressUrl = (chainId: number, address: string) =>
  l1AddressUrl(chainId, address) ?? undefined

/** L2 explorer tx-effects link over the shared network mapping. */
export function l2TxUrl(network: Network, nodeUrl: string, txHash: string): string {
  return `${l2ExplorerTxEffectsBase(network, nodeUrl)}${txHash}`
}
