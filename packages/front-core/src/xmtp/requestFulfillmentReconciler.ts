/**
 * Flips pending outgoing payment-request rows to `fulfilled` when the verified
 * incoming transfer they claimed actually lands. The other half of
 * verification-gated fulfilment: `RequestReceiver` records the claimed tx hash
 * on the row when a `request-fulfilled` signal arrives before the transfer is
 * verified; this reconciler listens for `incomingTransfer` (emitted by
 * `TransactionStorage.addIncomingTokenTransaction` on every fresh verified
 * receive — driver and hint-poller paths alike) and completes the join.
 */

import { globalEventEmitter } from "../core/services/GlobalEventEmitter.js"
import type { RequestStorage } from "../core/storages/RequestStorage.js"
import type { TokenTransaction } from "../types/transactions.js"

import { fulfillmentSatisfiesRequest } from "./RequestReceiver.js"

export async function reconcileRequestFulfillments(
  store: RequestStorage,
  tx: TokenTransaction,
): Promise<void> {
  const hash = tx.txHash?.toLowerCase()
  if (!hash) return
  const all = await store.list()
  for (const row of all) {
    if (row.direction !== "outgoing" || row.status !== "pending") continue
    if ((row.fulfillmentTxHash ?? "").toLowerCase() !== hash) continue
    if (
      !fulfillmentSatisfiesRequest(row, {
        tokenAddress: tx.token.address,
        decimals: tx.token.decimals,
        amount: tx.token.amount,
      })
    ) {
      continue
    }
    await store.applyStatus(row.id, "fulfilled", tx.txHash)
  }
}

/** Subscribe; returns the unsubscribe. */
export function startRequestFulfillmentReconciler(store: RequestStorage): () => void {
  const onTransfer = (tx: TokenTransaction): void => {
    void reconcileRequestFulfillments(store, tx).catch((err) =>
      console.warn("[requestFulfillmentReconciler] reconcile failed:", err),
    )
  }
  globalEventEmitter.onIncomingTransfer(onTransfer)
  return () => globalEventEmitter.offIncomingTransfer(onTransfer)
}
