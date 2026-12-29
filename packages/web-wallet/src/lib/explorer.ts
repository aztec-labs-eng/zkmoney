import { l1AddressUrl, l1TxUrl, l2ExplorerTxEffectsBase } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

export { explorerName, l1AddressUrl, l1TxUrl } from "@obsidion/front-core"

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
