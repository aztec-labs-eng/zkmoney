/**
 * Flips pending outgoing payment-request rows to `fulfilled` when a verified incoming transfer
 * carrying the row's id in its on-chain `Transfer.meta` lands. Listens to `incomingTransfer`
 * (emitted by `TransactionStorage.addIncomingTokenTransaction` on every fresh verified receive —
 * driver and hint-poller paths alike). A contact request additionally requires the verified sender
 * attribution to be that contact; a link row (`contactTag: ""`) accepts any payer.
 */

import { globalEventEmitter } from "../core/services/GlobalEventEmitter.js"
import type { RequestStorage } from "../core/storages/RequestStorage.js"
import type { TokenTransaction } from "../types/transactions.js"

import { fulfillmentSatisfiesRequest } from "./RequestReceiver.js"

export async function reconcileRequestFulfillments(
  store: Pick<RequestStorage, "list" | "applyStatus">,
  tx: TokenTransaction,
): Promise<void> {
  const requestId = tx.requestId?.toLowerCase()
  if (!requestId || !tx.txHash) return
  const all = await store.list()
  for (const row of all) {
    if (row.direction !== "outgoing" || row.status !== "pending") continue
    if (row.id.toLowerCase() !== requestId) continue
    if (row.contactTag && row.contactTag.toLowerCase() !== (tx.from ?? "").toLowerCase()) continue
    if (!fulfillmentSatisfiesRequest(row, tx)) continue
    await store.applyStatus(row.id, "fulfilled", tx.txHash)
  }
}

/** Subscribe; returns the unsubscribe. */
export function startRequestFulfillmentReconciler(
  store: Pick<RequestStorage, "list" | "applyStatus">,
): () => void {
  const onTransfer = (tx: TokenTransaction): void => {
    void reconcileRequestFulfillments(store, tx).catch((err) =>
      console.warn("[requestFulfillmentReconciler] reconcile failed:", err),
    )
  }
  globalEventEmitter.onIncomingTransfer(onTransfer)
  return () => globalEventEmitter.offIncomingTransfer(onTransfer)
}
