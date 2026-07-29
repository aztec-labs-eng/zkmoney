/**
 * Local-only persistence for P2P payment requests created from the contact
 * detail flow. Outgoing requests show in your own chat history immediately;
 * delivery to the contact's device is handled separately by the discovery
 * layer (see `RequestDelivery` below — currently a no-op stub).
 *
 * Incoming requests written from the discovery layer should also flow through
 * this module so the chat-history merge in `payments.tsx` stays a single
 * source of truth.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import { REQUEST_STORAGE_KEY } from "@obsidion/front-core"
import type { PaymentRequest, RequestStatus } from "@obsidion/front-core"

export type {
  PaymentRequest,
  RequestDirection,
  RequestKind,
  RequestStatus,
} from "@obsidion/front-core"

const STORAGE_KEY = REQUEST_STORAGE_KEY

interface StoredShape {
  requests: PaymentRequest[]
}

// Status transition ranks used by the monotonic guard. `fulfilled` is terminal
// and always wins (a real on-chain payment is authoritative); `declined` /
// `cancelled` are only reachable from `pending`.
function canApply(current: RequestStatus, next: RequestStatus): boolean {
  if (current === next) return false
  if (next === "fulfilled") return current !== "fulfilled"
  return current === "pending"
}

async function read(): Promise<PaymentRequest[]> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as StoredShape
    if (!Array.isArray(parsed.requests)) return []
    // Migrate-on-read: rows written before `kind` existed are contact requests.
    return parsed.requests.map((r) => ({ ...r, kind: r.kind ?? "contact" }))
  } catch {
    return []
  }
}

async function write(requests: PaymentRequest[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ requests } satisfies StoredShape))
}

// Change listeners — UI hooks subscribe so lists react to XMTP arrivals and
// status flips without polling. Notified after every successful write.
const listeners = new Set<() => void>()

export function subscribeToRequestChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notifyChanged(): void {
  for (const listener of listeners) listener()
}

export const RequestStorage = {
  async list(): Promise<PaymentRequest[]> {
    return read()
  },

  async listForContact(contactTag: string): Promise<PaymentRequest[]> {
    const all = await read()
    const tag = contactTag.toLowerCase()
    return all.filter((r) => r.contactTag.toLowerCase() === tag)
  },

  async add(request: PaymentRequest): Promise<void> {
    const all = await read()
    all.push(request)
    await write(all)
    notifyChanged()
  },

  /**
   * Insert a request only if no row with the same `id` exists. `inserted:false`
   * means a row is already present (dedup on the `requestId` join key). Used by
   * the receiver path so a re-delivered incoming request is a no-op.
   */
  async addIfAbsent(request: PaymentRequest): Promise<{ inserted: boolean }> {
    const all = await read()
    if (all.some((r) => r.id === request.id)) return { inserted: false }
    all.push(request)
    await write(all)
    notifyChanged()
    return { inserted: true }
  },

  async findById(id: string): Promise<PaymentRequest | null> {
    const all = await read()
    return all.find((r) => r.id === id) ?? null
  },

  /**
   * Apply a status transition under the monotonic guard. `applied:false` when
   * there is no matching row or the transition is disallowed (e.g. already
   * fulfilled). Idempotent — re-applying the same status is a no-op.
   */
  async applyStatus(
    id: string,
    status: RequestStatus,
    txHash?: string,
  ): Promise<{ applied: boolean }> {
    const all = await read()
    const idx = all.findIndex((r) => r.id === id)
    if (idx < 0) return { applied: false }
    if (!canApply(all[idx].status, status)) return { applied: false }
    all[idx] = { ...all[idx], status, ...(txHash ? { fulfillmentTxHash: txHash } : {}) }
    await write(all)
    notifyChanged()
    return { applied: true }
  },

  async setStatus(id: string, status: RequestStatus): Promise<void> {
    await this.applyStatus(id, status)
  },

  async setStatusWithTxHash(id: string, status: RequestStatus, txHash: string): Promise<void> {
    await this.applyStatus(id, status, txHash)
  },

  async remove(id: string): Promise<void> {
    const all = await read()
    await write(all.filter((r) => r.id !== id))
    notifyChanged()
  },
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
