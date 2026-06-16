import { ISSUED_CONNECT_STORAGE_KEY } from "./storage-constants.js"
import type { IStorageAdapter } from "./adapter.js"

/**
 * IssuedConnectStorage — the sharer-side local ledger of handshake connects this
 * device has minted.
 *
 * When the sharer mints a connect (`HandshakeConnectService.create`), the per-share
 * UUID goes inside the encrypted connect, and the device keeps the
 * `uuid → { handle, deletionKey }` mapping here. Later, a scanner's XMTP
 * connect-back echoes the UUID back; the receiver looks it up here to
 * (a) confirm the connect-back corresponds to a connect *this* device issued and
 * (b) recover the `deletionKey` needed to revoke the connect on the server.
 *
 * The `deletionKey` is the sensitive value — it lets the holder revoke the
 * connect. It lives device-only and never leaves except as a delete proof to the
 * server. A reinstall loses this store; the orphaned connect is then reclaimed by
 * the server TTL.
 *
 * Entries carry `createdAt`; on every load we prune anything older than the
 * client-side max age so a stale device store doesn't grow unbounded. The prune
 * window is intentionally generous relative to the server TTL — the local entry
 * only needs to outlive the connect-back delivery window.
 */
export interface IssuedConnectRecord {
  /** The connect's public handle (server id). */
  handle: string
  /** Raw deletion-key hex — the revoke proof. Device-only. */
  deletionKey: string
  /** Epoch ms at mint time; drives prune-on-load. */
  createdAt: number
}

// TODO: ask others about this, may not be ideal.
/** Default local prune horizon (7 days) — matches the server TTL ceiling. */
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
    return (
      typeof v.handle === "string" &&
      typeof v.deletionKey === "string" &&
      typeof v.createdAt === "number" &&
      Number.isFinite(v.createdAt)
    )
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(ISSUED_CONNECT_STORAGE_KEY, JSON.stringify(this.entries))
  }

  /**
   * Record a freshly-minted connect keyed by its per-share UUID. `createdAt`
   * defaults to now; overridable for tests.
   */
  public async record(
    uuid: string,
    handle: string,
    deletionKey: string,
    createdAt: number = Date.now(),
  ): Promise<void> {
    await this.ensureLoaded()
    this.entries[uuid] = { handle, deletionKey, createdAt }
    await this.saveToStorage()
  }

  /**
   * Record a freshly-minted *serverless* handshake keyed by its per-share UUID.
   *
   * In the serverless (inline-CBOR) design there is no server blob, so there is
   * no `handle` / `deletionKey` to keep — the uuid is purely the local
   * connect-back matching token. We still persist empty-string `handle` /
   * `deletionKey` so the record satisfies the existing `isValidRecord` validator
   * (those vestigial fields are dropped in the server-removal unit). `createdAt`
   * defaults to now; overridable for tests.
   */
  public async recordHandshake(uuid: string, createdAt: number = Date.now()): Promise<void> {
    await this.record(uuid, "", "", createdAt)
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
