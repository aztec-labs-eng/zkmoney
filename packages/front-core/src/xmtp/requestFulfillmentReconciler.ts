/**
 * Flips pending outgoing payment-request rows to `fulfilled` when a verified incoming transfer
 * carrying the row's id in its on-chain `Transfer.meta` lands. Listens to `incomingTransfer`
 * (emitted by `TransactionStorage.addIncomingTokenTransaction` on every fresh verified receive —
 * driver and hint-poller paths alike). A contact request additionally requires the verified sender
 * attribution to be that contact; a link row (`contactTag: ""`) accepts any payer.
 */

import { globalEventEmitter } from "../core/services/GlobalEventEmitter.js"
import type { RequestStorage } from "../core/storages/RequestStorage.js"
import type { TransactionStorage } from "../core/storages/TransactionStorage.js"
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

/**
 * Subscribe; returns the unsubscribe. `transfers` arms a startup sweep over already-persisted
 * receives, so a join missed while unsubscribed (boot ordering, a transient store failure, a crash
 * between announce and row write) heals on the next start — `incomingTransfer` fires only once per
 * insert, so the live listener alone cannot recover a missed emit.
 */
export function startRequestFulfillmentReconciler(
  store: Pick<RequestStorage, "list" | "applyStatus">,
  transfers?: Pick<TransactionStorage, "getTransactions">,
): () => void {
  const onTransfer = (tx: TokenTransaction): void => {
    void reconcileRequestFulfillments(store, tx).catch((err) =>
      console.warn("[requestFulfillmentReconciler] reconcile failed:", err),
    )
  }
  globalEventEmitter.onIncomingTransfer(onTransfer)
  if (transfers) void sweepPersistedReceives(store, transfers)
  return () => globalEventEmitter.offIncomingTransfer(onTransfer)
}

async function sweepPersistedReceives(
  store: Pick<RequestStorage, "list" | "applyStatus">,
  transfers: Pick<TransactionStorage, "getTransactions">,
): Promise<void> {
  try {
    const txs = await transfers.getTransactions()
    for (const tx of txs) {
      if (tx.action !== "receive") continue
      const receive = tx as TokenTransaction
      if (!receive.requestId) continue
      await reconcileRequestFulfillments(store, receive)
    }
  } catch (err) {
    console.warn("[requestFulfillmentReconciler] startup sweep failed:", err)
  }
}
