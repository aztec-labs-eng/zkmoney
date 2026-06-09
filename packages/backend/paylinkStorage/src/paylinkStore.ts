import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"

interface PaylinkData {
  encryptedData: string
  timestamp: number
}

/**
 * Handshake-connect record (QR / link contact handshake — Unit 1).
 *
 * The server stores ONLY ciphertext + the deletion-key commitment + TTL
 * bookkeeping. It never sees the decryption key (carried in the link fragment)
 * or the plaintext. `commitment = SHA-256(deletionKey || handle)`, hex.
 */
interface ConnectData {
  encryptedData: string
  commitment: string
  createdAt: number
  expiresAt: number
}

/**
 * Result of an authenticated connect delete. `deleted` means a live connect was
 * removed; `alreadyGone` means there was nothing to delete (idempotent
 * terminal — NOT an error). `forbidden` means the presented proof did not
 * match the stored commitment (or the connect is present but the key is wrong).
 */
type DeleteConnectResult = "deleted" | "alreadyGone" | "forbidden"

// Default + clamp bounds for connect TTL. The handshake connect-back must arrive
// within the TTL window, so the floor is generous; the ceiling stops a client
// pinning a connect forever.
const DEFAULT_CONNECT_TTL_MS = 3 * 24 * 60 * 60 * 1000 // 3 days
const MIN_CONNECT_TTL_MS = 60 * 1000 // 1 minute
const MAX_CONNECT_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

// This is simple MVP before we commit to a DB.
//
// CONCURRENCY NOTE (flat-file): this store is an in-memory Map mirrored to a
// JSON file. Node runs our handlers on a single thread, so individual store /
// get / delete operations and the TTL sweep do not interleave at the JS level
// (no torn Map state). The remaining risk is purely at the *disk* layer: two
// near-simultaneous writes both call `saveToDisk()`, and the later write wins
// (last-writer-wins on the whole file). Because the in-memory Map is always the
// source of truth within a process and every mutation re-serializes the full
// Map, a crash mid-write is the only way to lose a record — and on restart we
// simply reload whatever last landed. For a single-process dev tier this is
// acceptable. DO NOT rely on this for a multi-process / multi-instance
// deployment: that needs the DB backing (see README "Tier divergence"). Flagged
// as a follow-up rather than introducing a DB in this unit.

class PaylinkStore {
  private static paylinks: Map<string, PaylinkData> = new Map()
  private static connects: Map<string, ConnectData> = new Map()
  private static network = process.env.NETWORK || "sandbox"
  private static dataDir = path.join(process.cwd(), "data", PaylinkStore.network)
  private static dataFile = path.join(PaylinkStore.dataDir, "paylinks.json")
  private static connectFile = path.join(PaylinkStore.dataDir, "connects.json")
  private static initialized = false

  private static saveToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const paylinkData: Record<string, PaylinkData> = {}
    for (const [hash, data] of this.paylinks.entries()) {
      paylinkData[hash] = data
    }

    fs.writeFileSync(this.dataFile, JSON.stringify(paylinkData, null, 2))

    console.log("Paylink data saved to disk")
  }

  private static saveConnectsToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const connectData: Record<string, ConnectData> = {}
    for (const [handle, data] of this.connects.entries()) {
      connectData[handle] = {
        encryptedData: data.encryptedData,
        commitment: data.commitment,
        createdAt: data.createdAt,
        expiresAt: data.expiresAt,
      }
    }

    fs.writeFileSync(this.connectFile, JSON.stringify(connectData, null, 2))
  }

  private static normalizeConnectData(data: unknown): ConnectData | null {
    if (!data || typeof data !== "object") return null

    const candidate = data as Partial<ConnectData>
    if (
      typeof candidate.encryptedData !== "string" ||
      typeof candidate.commitment !== "string" ||
      typeof candidate.createdAt !== "number" ||
      typeof candidate.expiresAt !== "number"
    ) {
      return null
    }

    return {
      encryptedData: candidate.encryptedData,
      commitment: candidate.commitment,
      createdAt: candidate.createdAt,
      expiresAt: candidate.expiresAt,
    }
  }

  private static loadFromDisk() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
        this.initialized = true
        return
      }

      if (fs.existsSync(this.dataFile)) {
        const fileData = JSON.parse(fs.readFileSync(this.dataFile, "utf8"))
        for (const [hash, data] of Object.entries(fileData)) {
          this.paylinks.set(hash, data as PaylinkData)
        }
        console.log(`Loaded ${this.paylinks.size} paylinks from disk`)
      }

      if (fs.existsSync(this.connectFile)) {
        const connectData = JSON.parse(fs.readFileSync(this.connectFile, "utf8"))
        for (const [handle, data] of Object.entries(connectData)) {
          const normalized = this.normalizeConnectData(data)
          if (normalized) {
            this.connects.set(handle, normalized)
          }
        }
        console.log(`Loaded ${this.connects.size} connects from disk`)
      }

      this.initialized = true
    } catch (error) {
      console.error("Error loading paylink data from disk:", error)
      this.initialized = true
    }
  }

  private static ensureInitialized() {
    if (!this.initialized) {
      this.loadFromDisk()
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Legacy paylink store/fetch (unchanged behaviour)                  */
  /* ------------------------------------------------------------------ */

  static storePaylink(hash: string, encryptedData: string): void {
    this.ensureInitialized()

    console.log(`Storing paylink with hash: ${hash}`)

    this.paylinks.set(hash, {
      encryptedData,
      timestamp: Date.now(),
    })

    this.saveToDisk()
  }

  static getPaylink(hash: string): string | null {
    this.ensureInitialized()

    console.log(`Retrieving paylink with hash: ${hash}`)

    const data = this.paylinks.get(hash)
    if (!data) {
      console.log(`No paylink found for hash: ${hash}`)
      return null
    }

    console.log(`Found paylink for hash: ${hash}`)
    return data.encryptedData
  }

  static hasPaylink(hash: string): boolean {
    this.ensureInitialized()
    return this.paylinks.has(hash)
  }

  static getCount(): number {
    this.ensureInitialized()
    return this.paylinks.size
  }

  /* ------------------------------------------------------------------ */
  /*  Handshake-connect store (delete-auth + TTL)                          */
  /* ------------------------------------------------------------------ */

  /**
   * Clamp a client-supplied TTL hint into the allowed window, defaulting when
   * absent.
   */
  private static resolveTtlMs(ttlMs?: number): number {
    if (ttlMs === undefined) return DEFAULT_CONNECT_TTL_MS
    return Math.min(Math.max(ttlMs, MIN_CONNECT_TTL_MS), MAX_CONNECT_TTL_MS)
  }

  /**
   * Remove every connect whose TTL has elapsed. Returns the number swept. Called
   * lazily on every read/write path (and exposed for an explicit sweep timer).
   */
  static sweepExpiredConnects(now: number = Date.now()): number {
    this.ensureInitialized()

    let swept = 0
    for (const [handle, data] of this.connects.entries()) {
      if (data.expiresAt <= now) {
        this.connects.delete(handle)
        swept++
      }
    }

    if (swept > 0) {
      this.saveConnectsToDisk()
    }

    return swept
  }

  /**
   * Store a handshake connect. Sweeps expired connects before inserting. The server
   * never sees the decryption key/plaintext — only ciphertext + the
   * deletion-key commitment + TTL metadata.
   */
  static storeConnect(params: {
    handle: string
    encryptedData: string
    commitment: string
    ttlMs?: number
  }): { expiresAt: number } {
    this.ensureInitialized()
    this.sweepExpiredConnects()

    const now = Date.now()
    const expiresAt = now + this.resolveTtlMs(params.ttlMs)

    this.connects.set(params.handle, {
      encryptedData: params.encryptedData,
      commitment: params.commitment,
      createdAt: now,
      expiresAt,
    })

    this.saveConnectsToDisk()

    return { expiresAt }
  }

  /**
   * Fetch a connect's ciphertext by handle. Returns null if absent or expired
   * (an expired connect is swept and treated as gone).
   */
  static getConnect(handle: string): string | null {
    this.ensureInitialized()

    const data = this.connects.get(handle)
    if (!data) return null

    if (data.expiresAt <= Date.now()) {
      this.connects.delete(handle)
      this.saveConnectsToDisk()
      return null
    }

    return data.encryptedData
  }

  static hasConnect(handle: string): boolean {
    return this.getConnect(handle) !== null
  }

  /**
   * Authenticated, idempotent, replay-safe connect delete.
   *
   * The caller presents `(deletionKey, handle)`. We recompute
   * `SHA-256(deletionKey || handle)` and compare it constant-time against the
   * stored commitment. Binding the commitment to the handle means a captured
   * delete-proof cannot be replayed against a *different* connect later uploaded
   * under the same handle (its commitment will differ).
   *
   * - connect absent / already expired  -> "alreadyGone" (idempotent terminal)
   * - proof mismatches the commitment -> "forbidden" (connect left intact)
   * - proof matches                   -> "deleted"
   */
  static deleteConnect(handle: string, deletionKey: string): DeleteConnectResult {
    this.ensureInitialized()

    const data = this.connects.get(handle)

    // Treat an expired connect as already gone (idempotent terminal).
    if (data && data.expiresAt <= Date.now()) {
      this.connects.delete(handle)
      this.saveConnectsToDisk()
      return "alreadyGone"
    }

    if (!data) return "alreadyGone"

    const expected = Buffer.from(data.commitment, "hex")
    const presented = crypto
      .createHash("sha256")
      .update(Buffer.from(deletionKey, "hex"))
      .update(Buffer.from(handle, "hex"))
      .digest()

    // Constant-time comparison. timingSafeEqual throws on length mismatch, so
    // guard the lengths first (and a length mismatch is itself a mismatch).
    if (expected.length !== presented.length || !crypto.timingSafeEqual(expected, presented)) {
      return "forbidden"
    }

    this.connects.delete(handle)
    this.saveConnectsToDisk()
    return "deleted"
  }

  static getConnectCount(): number {
    this.ensureInitialized()
    return this.connects.size
  }

  /**
   * Helper for clients/tests: compute the commitment the server expects for a
   * given `(deletionKey, handle)` pair. Kept here so the binding rule
   * (`SHA-256(deletionKey || handle)`) has a single canonical definition.
   */
  static computeCommitment(deletionKey: string, handle: string): string {
    return crypto
      .createHash("sha256")
      .update(Buffer.from(deletionKey, "hex"))
      .update(Buffer.from(handle, "hex"))
      .digest("hex")
  }

  // For testing: clear all paylinks
  static clearAll(): void {
    this.paylinks.clear()
    this.connects.clear()
    this.initialized = false

    // Also remove disk files if they exist. Use `force` so a concurrent
    // clearAll() (parallel test workers share one process + data dir) that
    // already removed the file doesn't trip a TOCTOU ENOENT race between the
    // existence check and the unlink.
    fs.rmSync(this.dataFile, { force: true })
    fs.rmSync(this.connectFile, { force: true })
  }
}

export default PaylinkStore
