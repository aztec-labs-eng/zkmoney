/**
 * Module-level singleton for `OutgoingBroadcastQueue`. Constructed lazily
 * by `pendingHintPollerWiring`; the send path uses `peekBroadcastQueue()`
 * synchronously. Not reset on unmount — an in-flight enqueue from
 * `usePaymentFlow` can outlive a screen mount.
 */

import {
  OutgoingBroadcastQueue,
  type IStorageAdapter,
  type PendingHintNodeLike,
  type TransferBroadcaster,
} from "@obsidion/front-core"

let instance: OutgoingBroadcastQueue | null = null
let loadPromise: Promise<OutgoingBroadcastQueue> | null = null

export interface BroadcastQueueDeps {
  storage: IStorageAdapter
  broadcaster: Pick<TransferBroadcaster, "broadcast">
  node: PendingHintNodeLike
}

export async function getOrCreateBroadcastQueue(
  deps: BroadcastQueueDeps,
): Promise<OutgoingBroadcastQueue> {
  if (instance) return instance
  if (loadPromise) return loadPromise

  loadPromise = (async () => {
    const queue = await OutgoingBroadcastQueue.create({
      storage: deps.storage,
      broadcaster: deps.broadcaster,
      // `dropped` never resurrects — give up immediately. Oracle throws
      // are non-fatal; stay pending and retry on the next drain.
      isTerminalForTxHash: async (txHash: string): Promise<boolean> => {
        try {
          const receipt = await deps.node.getTxReceipt(txHash)
          return receipt.status === "dropped"
        } catch {
          return false
        }
      },
    })
    instance = queue
    return queue
  })()

  return loadPromise
}

export function peekBroadcastQueue(): OutgoingBroadcastQueue | null {
  return instance
}

/** Test-only reset. */
export function resetBroadcastQueueForTests(): void {
  instance = null
  loadPromise = null
}
