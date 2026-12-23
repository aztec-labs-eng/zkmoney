import { l2ExplorerTxEffectsBase } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

/** A public explorer: the name it goes by and its origin. */
export interface Explorer {
  name: string
  origin: string
}

/** Public explorers: the L1s and the bridge's origin chains. Local anvil has none. */
const EXPLORERS: Record<number, Explorer> = {
  1: { name: "Etherscan", origin: "https://etherscan.io" },
  11155111: { name: "Etherscan Sepolia", origin: "https://sepolia.etherscan.io" },
  8453: { name: "BaseScan", origin: "https://basescan.org" },
  42161: { name: "Arbiscan", origin: "https://arbiscan.io" },
  10: { name: "OP Mainnet Etherscan", origin: "https://optimistic.etherscan.io" },
  137: { name: "PolygonScan", origin: "https://polygonscan.com" },
  999: { name: "HyperEVMScan", origin: "https://hyperevmscan.io" },
  59144: { name: "LineaScan", origin: "https://lineascan.build" },
  130: { name: "Uniscan", origin: "https://uniscan.xyz" },
  57073: { name: "Ink explorer", origin: "https://explorer.inkonchain.com" },
  480: { name: "World Scan", origin: "https://worldscan.org" },
  324: { name: "ZKsync Block Explorer", origin: "https://explorer.zksync.io" },
  43114: { name: "SnowScan", origin: "https://snowscan.xyz" },
  143: { name: "MonadVision", origin: "https://monadvision.com" },
  9745: { name: "Plasmascan", origin: "https://plasmascan.to" },
  4326: { name: "MegaETH Etherscan", origin: "https://mega.etherscan.io" },
  56: { name: "BscScan", origin: "https://bscscan.com" },
  1868: { name: "Soneium Network explorer", origin: "https://soneium.blockscout.com" },
  4217: { name: "Tempo Explorer", origin: "https://tempo.com/explorer" },
  4663: { name: "Robinhood Chain explorer", origin: "https://robinhoodchain.blockscout.com" },
  5042: { name: "Arc Mainnet explorer", origin: "https://explorer.arc.io" },
}

const explorerOrigin = (chainId: number): string | null => EXPLORERS[chainId]?.origin ?? null

/** An address's page on its chain's explorer, with the explorer's name; null with no explorer. */
export function addressExplorer(
  chainId: number,
  address: string,
): { name: string; url: string } | null {
  const explorer = EXPLORERS[chainId]
  return explorer ? { name: explorer.name, url: `${explorer.origin}/address/${address}` } : null
}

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

/** A bridge origin chain's tx link; undefined where the chain has no listed explorer. */
export const originTxUrl = (chainId: number, txHash: string) =>
  l1TxUrl(chainId, txHash) ?? undefined

/** A bridge origin chain's address link; undefined where the chain has no listed explorer. */
export const originAddressUrl = (chainId: number, address: string) =>
  l1AddressUrl(chainId, address) ?? undefined

/** L2 explorer tx-effects link over the shared network mapping. */
export function l2TxUrl(network: Network, nodeUrl: string, txHash: string): string {
  return `${l2ExplorerTxEffectsBase(network, nodeUrl)}${txHash}`
}
