import type { PayoutTicketWire } from "@obsidion/sdk"
import type { IStorageAdapter, StorageLock } from "./adapter.js"
import { POT_TICKET_STORAGE_PREFIX } from "./storage-constants.js"

/** One verified payout ticket for one slot of a pot that saves. */
export interface PotTicketRow {
  memberIndex: number
  ticket: PayoutTicketWire
  senderTag?: string
  /** Set when this device signed it. */
  mine?: boolean
  receivedAt: number
}

/** Tickets kept per slot; older ones are dropped. */
const TICKETS_PER_SLOT = 4

/**
 * `IStorageAdapter`-backed store of payout tickets, one key per pot escrow address. Keeps the newest
 * few per slot and drops expired ones on write; pushers pick among what is left.
 */
export class PotTicketStore {
  private static instance: PotTicketStore | null = null

  static get(storage?: IStorageAdapter, lock?: StorageLock): PotTicketStore {
    if (!PotTicketStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      PotTicketStore.instance = new PotTicketStore(storage, lock)
    }
    return PotTicketStore.instance
  }

  /** Test seam — drops the singleton. */
  static resetForTests(): void {
    PotTicketStore.instance = null
  }

  private listeners = new Set<(potAddress: string) => void>()

  constructor(private storage: IStorageAdapter, private lock?: StorageLock) {}

  private key(potAddress: string): string {
    return `${POT_TICKET_STORAGE_PREFIX}${potAddress.toLowerCase()}`
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock ? this.lock(fn) : fn()
  }

  private async read(potAddress: string): Promise<PotTicketRow[]> {
    const raw = await this.storage.getItem(this.key(potAddress))
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as PotTicketRow[]) : []
    } catch {
      return []
    }
  }

  subscribe(listener: (potAddress: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Unexpired tickets, newest first. `now` is unix seconds. */
  async list(potAddress: string, now: number, memberIndex?: number): Promise<PotTicketRow[]> {
    return (await this.read(potAddress))
      .filter(
        (r) =>
          r.ticket.validUntil > now && (memberIndex === undefined || r.memberIndex === memberIndex),
      )
      .sort((a, b) => b.ticket.validUntil - a.ticket.validUntil)
  }

  /** Insert unless the same ticket is held; drops expired rows and all but the newest per slot. */
  async add(potAddress: string, row: PotTicketRow, now: number): Promise<{ inserted: boolean }> {
    return this.mutate(async () => {
      const rows = (await this.read(potAddress)).filter((r) => r.ticket.validUntil > now)
      const signature = row.ticket.signature.toLowerCase()
      if (rows.some((r) => r.ticket.signature.toLowerCase() === signature))
        return { inserted: false }
      if (row.ticket.validUntil <= now) return { inserted: false }
      const slot = [...rows.filter((r) => r.memberIndex === row.memberIndex), row]
        .sort((a, b) => b.ticket.validUntil - a.ticket.validUntil)
        .slice(0, TICKETS_PER_SLOT)
      const kept = [...rows.filter((r) => r.memberIndex !== row.memberIndex), ...slot]
      await this.storage.setItem(this.key(potAddress), JSON.stringify(kept))
      const inserted = slot.includes(row)
      if (inserted) for (const listener of this.listeners) listener(potAddress.toLowerCase())
      return { inserted }
    })
  }
}
