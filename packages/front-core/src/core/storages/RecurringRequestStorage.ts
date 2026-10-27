import type { RecurringInterval } from "@obsidion/sdk"
import type { IStorageAdapter, StorageLock } from "./adapter.js"
import type { RequestDirection } from "./RequestStorage.js"
import { RECURRING_REQUEST_STORAGE_KEY } from "./storage-constants.js"

/**
 * `pending`: the payer has not answered. `active`: the payer subscribed. `declined` (by the payer)
 * and `cancelled` (by the requester) end the series.
 */
export type RecurringRequestStatus = "pending" | "active" | "declined" | "cancelled"

/** One recurring request. Its periods are ordinary `PaymentRequest` rows tagged with its `id`. */
export interface RecurringRequest {
  /** Series id; period `i`'s request id is `recurringPeriodRequestId(id, i)`. */
  id: string
  direction: RequestDirection
  /** The other party's bare tag: the payer on an outgoing series, the requester on an incoming one. */
  contactTag: string
  /** Display amount per period. */
  amount: number
  asset: string
  amountAtomic: string
  tokenDecimals: number
  tokenAddress?: string
  networkId?: string
  note?: string
  interval: RecurringInterval
  startAt: number
  count?: number
  endsAt?: number
  status: RecurringRequestStatus
  createdAt: number
  /** When the payer subscribed. */
  subscribedAt?: number
  /** When the series was declined or cancelled. No period due after it is requested. */
  stoppedAt?: number
}

interface StoredShape {
  series: RecurringRequest[]
}

function canApply(current: RecurringRequestStatus, next: RecurringRequestStatus): boolean {
  if (next === "active") return current === "pending"
  if (next === "declined" || next === "cancelled")
    return current === "pending" || current === "active"
  return false
}

/** `IStorageAdapter`-backed store for recurring requests, with a monotonic status guard. */
export class RecurringRequestStorage {
  private static instance: RecurringRequestStorage | null = null

  static get(storage?: IStorageAdapter, lock?: StorageLock): RecurringRequestStorage {
    if (!RecurringRequestStorage.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      RecurringRequestStorage.instance = new RecurringRequestStorage(storage, lock)
    }
    return RecurringRequestStorage.instance
  }

  static resetForTests(): void {
    RecurringRequestStorage.instance = null
  }

  private listeners = new Set<() => void>()

  constructor(private storage: IStorageAdapter, private lock?: StorageLock) {}

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock ? this.lock(fn) : fn()
  }

  private async read(): Promise<RecurringRequest[]> {
    const raw = await this.storage.getItem(RECURRING_REQUEST_STORAGE_KEY)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as StoredShape
      return Array.isArray(parsed.series) ? parsed.series : []
    } catch {
      return []
    }
  }

  private async write(series: RecurringRequest[]): Promise<void> {
    await this.storage.setItem(
      RECURRING_REQUEST_STORAGE_KEY,
      JSON.stringify({ series } satisfies StoredShape),
    )
    for (const listener of this.listeners) listener()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async list(): Promise<RecurringRequest[]> {
    return this.read()
  }

  async findById(id: string): Promise<RecurringRequest | null> {
    const lower = id.toLowerCase()
    return (await this.read()).find((s) => s.id.toLowerCase() === lower) ?? null
  }

  /** `inserted: false` when a series with the same id is already stored. */
  async addIfAbsent(series: RecurringRequest): Promise<{ inserted: boolean }> {
    return this.mutate(async () => {
      const all = await this.read()
      const lower = series.id.toLowerCase()
      if (all.some((s) => s.id.toLowerCase() === lower)) return { inserted: false }
      all.push(series)
      await this.write(all)
      return { inserted: true }
    })
  }

  /** `applied: false` for a missing series or a transition the guard refuses. */
  async applyStatus(
    id: string,
    status: RecurringRequestStatus,
    at: number = Date.now(),
  ): Promise<{ applied: boolean }> {
    return this.mutate(async () => {
      const all = await this.read()
      const lower = id.toLowerCase()
      const idx = all.findIndex((s) => s.id.toLowerCase() === lower)
      if (idx < 0 || !canApply(all[idx].status, status)) return { applied: false }
      all[idx] = {
        ...all[idx],
        status,
        ...(status === "active" ? { subscribedAt: at } : { stoppedAt: at }),
      }
      await this.write(all)
      return { applied: true }
    })
  }
}
