import type { PayoutTicketWire } from "@obsidion/sdk"
import type { IStorageAdapter, StorageLock } from "./adapter.js"
import { POT_JOIN_STORAGE_PREFIX } from "./storage-constants.js"

/** One member's verified attestation that it holds the pot at this address. */
export interface PotJoinRow {
  memberIndex: number
  /** The member's L2 address, as the roster names it. */
  member: string
  /** The member's own Oxide L1 account, where its deposit addresses recover to. */
  l1Account: string
  signature: string
  /** A pot that saves: the member's first payout ticket, verified against their pot key. */
  payoutTicket?: PayoutTicketWire
  /** Set when this device produced the attestation. */
  mine?: boolean
  senderTag?: string
  receivedAt: number
}

/**
 * `IStorageAdapter`-backed store of join attestations, one key per pot escrow address, one row per
 * roster slot. A pot opens once every slot has one.
 */
export class PotJoinStore {
  private static instance: PotJoinStore | null = null

  static get(storage?: IStorageAdapter, lock?: StorageLock): PotJoinStore {
    if (!PotJoinStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      PotJoinStore.instance = new PotJoinStore(storage, lock)
    }
    return PotJoinStore.instance
  }

  /** Test seam — drops the singleton. */
  static resetForTests(): void {
    PotJoinStore.instance = null
  }

  private listeners = new Set<(potAddress: string) => void>()

  constructor(private storage: IStorageAdapter, private lock?: StorageLock) {}

  private key(potAddress: string): string {
    return `${POT_JOIN_STORAGE_PREFIX}${potAddress.toLowerCase()}`
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock ? this.lock(fn) : fn()
  }

  private async read(potAddress: string): Promise<PotJoinRow[]> {
    const raw = await this.storage.getItem(this.key(potAddress))
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as PotJoinRow[]) : []
    } catch {
      return []
    }
  }

  subscribe(listener: (potAddress: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async list(potAddress: string): Promise<PotJoinRow[]> {
    return this.read(potAddress)
  }

  /** Whether every slot of a `memberCount` roster has attested; with `tickets`, each with a ticket. */
  async complete(
    potAddress: string,
    memberCount: number,
    opts?: { tickets?: boolean },
  ): Promise<boolean> {
    const rows = (await this.read(potAddress)).filter((row) => !opts?.tickets || row.payoutTicket)
    const slots = new Set(rows.map((row) => row.memberIndex))
    return Array.from({ length: memberCount }, (_, i) => i).every((i) => slots.has(i))
  }

  /** Insert unless the slot already has a row; a row without a payout ticket takes one that has. */
  async addIfAbsent(potAddress: string, row: PotJoinRow): Promise<{ inserted: boolean }> {
    return this.mutate(async () => {
      const rows = await this.read(potAddress)
      const at = rows.findIndex((r) => r.memberIndex === row.memberIndex)
      if (at >= 0 && (rows[at]!.payoutTicket || !row.payoutTicket)) return { inserted: false }
      if (at >= 0) rows[at] = { ...rows[at]!, payoutTicket: row.payoutTicket }
      else rows.push(row)
      await this.storage.setItem(this.key(potAddress), JSON.stringify(rows))
      for (const listener of this.listeners) listener(potAddress.toLowerCase())
      return { inserted: true }
    })
  }
}
