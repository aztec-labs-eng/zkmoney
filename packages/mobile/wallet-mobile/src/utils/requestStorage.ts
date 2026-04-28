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

const STORAGE_KEY = "obsidion.payment-requests.v1"

export type RequestDirection = "outgoing" | "incoming"

export type RequestStatus = "pending" | "cancelled" | "declined" | "fulfilled"

export interface PaymentRequest {
  id: string
  /** Bare tag (no leading `@`, no `.zk.money`). Matches AddressBookStorage. */
  contactTag: string
  /** USD amount as a number. */
  amount: number
  /** Asset symbol — currently always "USDC". */
  asset: string
  direction: RequestDirection
  status: RequestStatus
  /** ms since epoch. */
  createdAt: number
  /** Optional free-form note. Reserved for future use. */
  note?: string
}

interface StoredShape {
  requests: PaymentRequest[]
}

async function read(): Promise<PaymentRequest[]> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as StoredShape
    return Array.isArray(parsed.requests) ? parsed.requests : []
  } catch {
    return []
  }
}

async function write(requests: PaymentRequest[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ requests } satisfies StoredShape))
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
  },

  async setStatus(id: string, status: RequestStatus): Promise<void> {
    const all = await read()
    const idx = all.findIndex((r) => r.id === id)
    if (idx < 0) return
    all[idx] = { ...all[idx], status }
    await write(all)
  },

  async remove(id: string): Promise<void> {
    const all = await read()
    await write(all.filter((r) => r.id !== id))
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
