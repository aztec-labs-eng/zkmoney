import type { Network } from "@kohaku-eth/plugins"
import type { Broadcaster } from "@kohaku-eth/plugins/broadcaster"
import { Tx, TxHash } from "@aztec-labs/stdlib/tx"
import { hostNodeClient } from "./network"
import type { ZkMoneyPrivateOperation } from "./unshield"

export interface ZkMoneyBroadcastResult {
  txHash: string
}

/**
 * Sends a proven unshield to an Aztec node. Oxide's relayer releases the withdrawal on L1 once the
 * tx is mined; nothing here signs or pays on L1.
 */
export function createZkMoneyBroadcaster(
  network: Network,
  params: { nodeUrl: string; nodeApiKey?: string },
): Broadcaster<ZkMoneyPrivateOperation, ZkMoneyBroadcastResult> {
  const node = hostNodeClient(network, params.nodeUrl, params.nodeApiKey)
  return {
    async broadcast(operation) {
      if (Date.now() >= operation.expiresAtMs) {
        throw new Error(
          `unshield ${operation.txHash} expired before it was broadcast; prepare it again`,
        )
      }
      const tx = Tx.fromBuffer(Buffer.from(operation.tx.slice(2), "hex"))
      if (await node.getTxEffect(TxHash.fromString(operation.txHash)))
        return { txHash: operation.txHash }
      await node.sendTx(tx)
      return { txHash: operation.txHash }
    },
  }
}
