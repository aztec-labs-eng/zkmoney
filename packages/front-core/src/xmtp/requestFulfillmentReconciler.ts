/**
 * Flips pending outgoing payment-request rows to `fulfilled` when a verified incoming transfer
 * carrying the row's id in its on-chain `Transfer.meta` lands. Two triggers cover both arrival
 * orders:
 *   - `incomingTransfer` (emitted by `TransactionStorage.addIncomingTokenTransaction` on every
 *     fresh verified receive) — the receive lands after the request row;
 *   - a request-store change + a start-time sweep, reverse-joining pending rows against already
 *     stored receives via `findReceiveByRequestId` — the receive landed first (storage replay,
 *     multi-device sync).
 * A contact request additionally requires the verified sender attribution to be that contact; a
 * link row (`contactTag: ""`) accepts any payer. All paths are idempotent (`applyStatus` guards).
 */

import { globalEventEmitter } from "../core/services/GlobalEventEmitter.js"
import type { RequestStorage } from "../core/storages/RequestStorage.js"
import type { TokenTransaction } from "../types/transactions.js"

import { fulfillmentSatisfiesRequest } from "./RequestReceiver.js"

type RequestStore = Pick<RequestStorage, "list" | "applyStatus"> &
  Partial<Pick<RequestStorage, "subscribe">>

/** Receives lookup for the reverse join. */
export type ReceiveByRequestId = {
  findReceiveByRequestId(requestId: string): Promise<TokenTransaction | null>
}

export async function reconcileRequestFulfillments(
  store: RequestStore,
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

/** Reverse join: for each pending outgoing row, look for an already-stored fulfilling receive. */
async function sweepPendingRequests(
  store: RequestStore,
  receives: ReceiveByRequestId,
): Promise<void> {
  const all = await store.list()
  for (const row of all) {
    if (row.direction !== "outgoing" || row.status !== "pending") continue
    const tx = await receives.findReceiveByRequestId(row.id)
    if (!tx?.txHash) continue
    if (row.contactTag && row.contactTag.toLowerCase() !== (tx.from ?? "").toLowerCase()) continue
    if (!fulfillmentSatisfiesRequest(row, tx)) continue
    await store.applyStatus(row.id, "fulfilled", tx.txHash)
  }
}

/**
 * Subscribe; returns the unsubscribe. When `receives` is supplied, a sweep runs at start and on
 * every request-store change, so a request row that lands after its receive still flips.
 */
export function startRequestFulfillmentReconciler(
  store: RequestStore,
  receives?: ReceiveByRequestId,
): () => void {
  const onTransfer = (tx: TokenTransaction): void => {
    void reconcileRequestFulfillments(store, tx).catch((err) =>
      console.warn("[requestFulfillmentReconciler] reconcile failed:", err),
    )
  }
  globalEventEmitter.onIncomingTransfer(onTransfer)

  let unsubscribeStore: (() => void) | undefined
  if (receives) {
    let sweeping = false
    let dirty = false
    const sweep = (): void => {
      if (sweeping) {
        dirty = true
        return
      }
      sweeping = true
      void sweepPendingRequests(store, receives)
        .catch((err) => console.warn("[requestFulfillmentReconciler] sweep failed:", err))
        .finally(() => {
          sweeping = false
          if (dirty) {
            dirty = false
            sweep()
          }
        })
    }
    sweep()
    unsubscribeStore = store.subscribe?.(sweep)
  }

  return () => {
    globalEventEmitter.offIncomingTransfer(onTransfer)
    unsubscribeStore?.()
  }
}
