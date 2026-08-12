/**
 * Mobile binding of front-core `RequestStorage` to AsyncStorage.
 * Local P2P request rows; delivery is separate (`RequestDelivery`).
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

/** Notify after successful writes — UI hooks subscribe instead of polling. */
export function subscribeToRequestChanges(listener: () => void): () => void {
  return store.subscribe(listener)
}

export const RequestStorage = {
  list: (): Promise<PaymentRequest[]> => store.list(),

  listForContact: (contactTag: string): Promise<PaymentRequest[]> =>
    store.listForContact(contactTag),

  add: (request: PaymentRequest): Promise<void> => store.add(request),

  /** Insert if absent; `inserted: false` = duplicate `id`. */
  addIfAbsent: (request: PaymentRequest): Promise<{ inserted: boolean }> =>
    store.addIfAbsent(request),

  findById: (id: string): Promise<PaymentRequest | null> => store.findById(id),

  /** Monotonic status flip; `applied: false` = missing or disallowed. */
  applyStatus: (
    id: string,
    status: RequestStatus,
    txHash?: string,
  ): Promise<{ applied: boolean }> => store.applyStatus(id, status, txHash),

  /** Remember an unverified fulfilment claim (status untouched). */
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

/** Outgoing-request delivery hook. Stub — discovery layer reassigns at mount. Always await. */
export const RequestDelivery = {
  async announce(_request: PaymentRequest): Promise<void> {
    // Intentionally empty. The discovery layer overrides / replaces this.
  },
}
