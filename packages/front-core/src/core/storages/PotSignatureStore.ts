import type { IStorageAdapter, StorageLock } from "./adapter.js"
import { POT_SIGNATURE_STORAGE_PREFIX } from "./storage-constants.js"

/**
 * One member's verified off-chain payout signature for a split link or a group. Rows are what this
 * device knows — its own signatures plus the ones gossiped to it over XMTP — never a chain-derived
 * ledger.
 */
export interface PotSignatureRow {
  /** Poseidon2 commitment to `amountsAtomic`; groups signatures into proposals. */
  proposalHash: string
  /** Payout amounts in roster order, base units. */
  amountsAtomic: string[]
  memberIndex: number
  /** Signer's pot-signing pubkey (roster-committed). */
  pubkey: string
  /** Schnorr (s || e), the contract's calldata form once limb-split. */
  signature: string
  /** Group proposals only: the client salt folded into `proposalHash`. */
  salt?: string
  /** Group proposals only: whether the proposal also closes the group. Folded into `proposalHash`
   * too, and needed to rebuild the proposal these signatures authorize. */
  closesGroup?: boolean
  /** Set when this device produced the signature. */
  mine?: boolean
  senderTag?: string
  senderXmtpAddress?: string
  receivedAt: number
}

/**
 * `IStorageAdapter`-backed store of payout signatures, one key per escrow address — pots and groups
 * share it. Dedupes on `(proposalHash, memberIndex)`, which for a group already covers the salt;
 * change listeners fire after every write so a pot or group screen can re-read without polling.
 */
export class PotSignatureStore {
  private static instance: PotSignatureStore | null = null

  static get(storage?: IStorageAdapter, lock?: StorageLock): PotSignatureStore {
    if (!PotSignatureStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      PotSignatureStore.instance = new PotSignatureStore(storage, lock)
    }
    return PotSignatureStore.instance
  }

  /** Test seam — drops the singleton. */
  static resetForTests(): void {
    PotSignatureStore.instance = null
  }

  private listeners = new Set<(potAddress: string) => void>()

  constructor(private storage: IStorageAdapter, private lock?: StorageLock) {}

  private key(potAddress: string): string {
    return `${POT_SIGNATURE_STORAGE_PREFIX}${potAddress.toLowerCase()}`
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock ? this.lock(fn) : fn()
  }

  private async read(potAddress: string): Promise<PotSignatureRow[]> {
    const raw = await this.storage.getItem(this.key(potAddress))
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as PotSignatureRow[]) : []
    } catch {
      return []
    }
  }

  private async write(potAddress: string, rows: PotSignatureRow[]): Promise<void> {
    await this.storage.setItem(this.key(potAddress), JSON.stringify(rows))
    for (const listener of this.listeners) listener(potAddress.toLowerCase())
  }

  subscribe(listener: (potAddress: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async list(potAddress: string): Promise<PotSignatureRow[]> {
    return this.read(potAddress)
  }

  /** Insert unless a row for the same `(proposalHash, memberIndex)` exists. */
  async addIfAbsent(potAddress: string, row: PotSignatureRow): Promise<{ inserted: boolean }> {
    return this.mutate(async () => {
      const rows = await this.read(potAddress)
      const dup = rows.some(
        (r) =>
          r.proposalHash.toLowerCase() === row.proposalHash.toLowerCase() &&
          r.memberIndex === row.memberIndex,
      )
      if (dup) return { inserted: false }
      rows.push(row)
      await this.write(potAddress, rows)
      return { inserted: true }
    })
  }

  async clear(potAddress: string): Promise<void> {
    await this.mutate(async () => {
      await this.storage.removeItem(this.key(potAddress))
      for (const listener of this.listeners) listener(potAddress.toLowerCase())
    })
  }
}
