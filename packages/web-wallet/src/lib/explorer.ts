import { l2ExplorerTxEffectsBase } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

/** L2 explorer tx-effects link over the shared network mapping. */
export function l2TxUrl(network: Network, nodeUrl: string, txHash: string): string {
  return `${l2ExplorerTxEffectsBase(network, nodeUrl)}${txHash}`
}
