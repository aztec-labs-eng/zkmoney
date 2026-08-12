/**
 * Local-only persistence for P2P payment requests created from the contact
 * detail flow. Outgoing requests show in your own chat history immediately;
 * delivery to the contact's device is handled separately by the discovery
 * layer (see `RequestDelivery` below — currently a no-op stub).
 *
 * Incoming requests written from the discovery layer should also flow through
 * this module so the chat-history merge in `payments.tsx` stays a single
 * source of truth.
 *
 * Thin wrapper over front-core's `RequestStorage` (same row shape, storage
 * key, and monotonic status guard) bound to the mobile AsyncStorage adapter.
 */

import { RequestStorage as FrontCoreRequestStorage } from "@obsidion/front-core"
import type { PaymentRequest, RequestStatus } from "@obsidion/front-core"

import { asyncStorageAdapter } from "@/platform/adapters"

export type {
  PaymentRequest,
  RequestDirection,
  RequestKind,
  RequestStatus,
} from "@obsidion/front-core"

const store = new FrontCoreRequestStorage(asyncStorageAdapter)

/** The underlying front-core store instance — for consumers that need the
 * class surface itself (e.g. `startRequestFulfillmentReconciler`). */
export const requestStorageInstance = store

// Change listeners — UI hooks subscribe so lists react to XMTP arrivals and
// status flips without polling. Notified after every successful write.
export function subscribeToRequestChanges(listener: () => void): () => void {
  return store.subscribe(listener)
}

export const RequestStorage = {
  list: (): Promise<PaymentRequest[]> => store.list(),

  listForContact: (contactTag: string): Promise<PaymentRequest[]> =>
    store.listForContact(contactTag),

  add: (request: PaymentRequest): Promise<void> => store.add(request),

  /**
   * Insert a request only if no row with the same `id` exists. `inserted:false`
   * means a row is already present (dedup on the `requestId` join key). Used by
   * the receiver path so a re-delivered incoming request is a no-op.
   */
  addIfAbsent: (request: PaymentRequest): Promise<{ inserted: boolean }> =>
    store.addIfAbsent(request),

  findById: (id: string): Promise<PaymentRequest | null> => store.findById(id),

  /**
   * Apply a status transition under the monotonic guard. `applied:false` when
   * there is no matching row or the transition is disallowed (e.g. already
   * fulfilled). Idempotent — re-applying the same status is a no-op.
   */
  applyStatus: (id: string, status: RequestStatus, txHash?: string): Promise<{ applied: boolean }> =>
    store.applyStatus(id, status, txHash),

  /** Remember an unverified fulfilment claim on a pending row (status untouched). */
  recordFulfillmentClaim: (id: string, txHash: string): Promise<void> =>
    store.recordFulfillmentClaim(id, txHash),

  async setStatus(id: string, status: RequestStatus): Promise<void> {
    await store.applyStatus(id, status)
  },

  async setStatusWithTxHash(id: string, status: RequestStatus, txHash: string): Promise<void> {
    await store.applyStatus(id, status, txHash)
  },

  remove: (id: string): Promise<void> => store.remove(id),
}

/**
 * Discovery hook for delivering an outgoing request to the contact's device.
 * Stubbed — wired up by the discovery layer separately. Callers should always
 * `await` it so the wiring point is visible in the call site.
 */
export const RequestDelivery = {
  async announce(_request: PaymentRequest): Promise<void> {
    // Intentionally empty. The discovery layer overrides / replaces this.
  },
}
