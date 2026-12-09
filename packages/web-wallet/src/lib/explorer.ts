import { l1AddressUrl, l1TxUrl, l2ExplorerTxEffectsBase } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

export { l1AddressUrl, l1TxUrl } from "@obsidion/front-core"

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
