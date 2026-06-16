import { ISSUED_CONNECT_STORAGE_KEY } from "./storage-constants.js"
import type { IStorageAdapter } from "./adapter.js"

/**
 * IssuedConnectStorage — the sharer-side local ledger of handshake codes this
 * device has minted (serverless QR / link contact handshake).
 *
 * When the sharer mints a code, the per-share UUID is encoded into the inline
 * packet, and the device records the UUID here. Later, a scanner's XMTP
 * connect-back echoes the UUID back; the receiver looks it up to confirm the
 * connect-back corresponds to a code *this* device issued, then removes it
 * (single-use auto-add). There is no server blob and nothing to revoke — the
 * UUID is purely the local matching token.
 *
 * A reinstall loses this store; a replayed link then simply can't be matched
 * (graceful no-add).
 *
 * Entries carry `createdAt`; on every load we prune anything older than the
 * max age so a stale device store doesn't grow unbounded. The window only needs
 * to outlive the connect-back delivery window (a scanner that scans offline may
 * not deliver its connect-back until it next reconnects).
 */
export interface IssuedConnectRecord {
  /** Epoch ms at mint time; drives prune-on-load. */
  createdAt: number
}

/**
 * Default local prune horizon (7 days). Bounds how long after minting a code a
 * connect-back can still be matched — generous so an offline scanner's
 * eventually-delivered connect-back still lands.
 */
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

type IssuedConnectMap = Record<string, IssuedConnectRecord>

export class IssuedConnectStorage {
  private static instance: IssuedConnectStorage | null = null
  private storage: IStorageAdapter
  private maxAgeMs: number
  private entries: IssuedConnectMap = {}
  private loadPromise: Promise<void> | null = null

  private constructor(storage: IStorageAdapter, maxAgeMs: number) {
    this.storage = storage
    this.maxAgeMs = maxAgeMs
  }

  static get(storage?: IStorageAdapter, maxAgeMs: number = DEFAULT_MAX_AGE_MS): IssuedConnectStorage {
    if (!IssuedConnectStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }
      IssuedConnectStorage.instance = new IssuedConnectStorage(storage, maxAgeMs)
    }
    return IssuedConnectStorage.instance
  }

  /** Test seam — drops the singleton. Production code never calls this. */
  static resetForTests(): void {
    IssuedConnectStorage.instance = null
  }

  /** Public initializer kept for caller compatibility (mobile calls this on mount). */
  public async initialize(): Promise<void> {
    await this.ensureLoaded()
  }

  /**
   * Single-flight load. Subsequent callers share the in-flight promise.
   * Rejected loads clear the cached promise so a transient adapter failure
   * doesn't permanently lock the singleton — the next public call retries.
   */
  private ensureLoaded(): Promise<void> {
    if (this.loadPromise === null) {
      this.loadPromise = this.doLoad().catch((error) => {
        this.loadPromise = null
        throw error
      })
    }
    return this.loadPromise
  }

  private async doLoad(): Promise<void> {
    const raw = await this.storage.getItem(ISSUED_CONNECT_STORAGE_KEY)
    if (raw === null) {
      this.entries = {}
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(ISSUED_CONNECT_STORAGE_KEY)
      this.entries = {}
      return
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      await this.storage.removeItem(ISSUED_CONNECT_STORAGE_KEY)
      this.entries = {}
      return
    }

    const now = Date.now()
    const cleaned: IssuedConnectMap = {}
    let changed = false
    for (const [uuid, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!this.isValidRecord(value)) {
        changed = true
        continue
      }
      // Prune expired entries on load.
      if (now - value.createdAt > this.maxAgeMs) {
        changed = true
        continue
      }
      cleaned[uuid] = value
    }

    this.entries = cleaned
    if (changed) {
      // Persist the pruned map so the same stale data isn't re-filtered next launch.
      await this.saveToStorage()
    }
  }

  private isValidRecord(value: unknown): value is IssuedConnectRecord {
    if (typeof value !== "object" || value === null) return false
    const v = value as Record<string, unknown>
    return typeof v.createdAt === "number" && Number.isFinite(v.createdAt)
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(ISSUED_CONNECT_STORAGE_KEY, JSON.stringify(this.entries))
  }

  /**
   * Record a freshly-minted handshake code keyed by its per-share UUID — the
   * local connect-back matching token. `createdAt` defaults to now; overridable
   * for tests.
   */
  public async recordHandshake(uuid: string, createdAt: number = Date.now()): Promise<void> {
    await this.ensureLoaded()
    this.entries[uuid] = { createdAt }
    await this.saveToStorage()
  }

  /**
   * Look up the local record for a UUID (the connect-back match). Returns
   * `null` when this device never issued (or has pruned/removed) that UUID —
   * the receiver treats that as "no match", not an error.
   */
  public async lookup(uuid: string): Promise<IssuedConnectRecord | null> {
    await this.ensureLoaded()
    return this.entries[uuid] ?? null
  }

  /** Remove the local record (called on redeem). No-op if absent. */
  public async remove(uuid: string): Promise<void> {
    await this.ensureLoaded()
    if (uuid in this.entries) {
      delete this.entries[uuid]
      await this.saveToStorage()
    }
  }
}
