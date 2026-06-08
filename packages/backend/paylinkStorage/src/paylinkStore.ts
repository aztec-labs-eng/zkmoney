import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"

interface PaylinkData {
  encryptedData: string
  timestamp: number
}

/**
 * Handshake-blob record (QR / link contact handshake — Unit 1).
 *
 * The server stores ONLY ciphertext + the deletion-key commitment + TTL/cap
 * bookkeeping. It never sees the decryption key (carried in the link fragment)
 * or the plaintext. `commitment = SHA-256(deletionKey || handle)`, hex.
 */
interface BlobData {
  encryptedData: string
  commitment: string
  deviceId: string
  createdAt: number
  expiresAt: number
}

/**
 * Result of an authenticated blob delete. `deleted` means a live blob was
 * removed; `alreadyGone` means there was nothing to delete (idempotent
 * terminal — NOT an error). `forbidden` means the presented proof did not
 * match the stored commitment (or the blob is present but the key is wrong).
 */
type DeleteBlobResult = "deleted" | "alreadyGone" | "forbidden"

// Default + clamp bounds for blob TTL. The handshake connect-back must arrive
// within the TTL window, so the floor is generous; the ceiling stops a client
// pinning a blob forever.
const DEFAULT_BLOB_TTL_MS = 3 * 24 * 60 * 60 * 1000 // 3 days
const MIN_BLOB_TTL_MS = 60 * 1000 // 1 minute
const MAX_BLOB_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

// Per-device cap on outstanding (un-redeemed) blobs. The coarse IP rate-limit
// (100/15min) is insufficient against a device parking many live blobs; beyond
// this cap we prune the device's oldest blob(s).
const MAX_BLOBS_PER_DEVICE = 20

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
  private static blobs: Map<string, BlobData> = new Map()
  private static network = process.env.NETWORK || "sandbox"
  private static dataDir = path.join(process.cwd(), "data", PaylinkStore.network)
  private static dataFile = path.join(PaylinkStore.dataDir, "paylinks.json")
  private static blobFile = path.join(PaylinkStore.dataDir, "blobs.json")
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

  private static saveBlobsToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const blobData: Record<string, BlobData> = {}
    for (const [handle, data] of this.blobs.entries()) {
      blobData[handle] = data
    }

    fs.writeFileSync(this.blobFile, JSON.stringify(blobData, null, 2))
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

      if (fs.existsSync(this.blobFile)) {
        const blobData = JSON.parse(fs.readFileSync(this.blobFile, "utf8"))
        for (const [handle, data] of Object.entries(blobData)) {
          this.blobs.set(handle, data as BlobData)
        }
        console.log(`Loaded ${this.blobs.size} blobs from disk`)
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
  /*  Handshake-blob store (delete-auth + TTL + per-device cap)         */
  /* ------------------------------------------------------------------ */

  /**
   * Clamp a client-supplied TTL hint into the allowed window, defaulting when
   * absent.
   */
  private static resolveTtlMs(ttlMs?: number): number {
    if (ttlMs === undefined) return DEFAULT_BLOB_TTL_MS
    return Math.min(Math.max(ttlMs, MIN_BLOB_TTL_MS), MAX_BLOB_TTL_MS)
  }

  /**
   * Remove every blob whose TTL has elapsed. Returns the number swept. Called
   * lazily on every read/write path (and exposed for an explicit sweep timer).
   */
  static sweepExpiredBlobs(now: number = Date.now()): number {
    this.ensureInitialized()

    let swept = 0
    for (const [handle, data] of this.blobs.entries()) {
      if (data.expiresAt <= now) {
        this.blobs.delete(handle)
        swept++
      }
    }

    if (swept > 0) {
      this.saveBlobsToDisk()
    }

    return swept
  }

  /**
   * Enforce the per-device cap by pruning the device's oldest blobs until it is
   * at most `MAX_BLOBS_PER_DEVICE - 1` (leaving room for the incoming one).
   * Caller is responsible for the subsequent `saveBlobsToDisk()`.
   */
  private static pruneDeviceOverflow(deviceId: string): void {
    const owned = [...this.blobs.entries()]
      .filter(([, data]) => data.deviceId === deviceId)
      .sort((a, b) => a[1].createdAt - b[1].createdAt) // oldest first

    // Prune oldest beyond the cap, reserving one slot for the new blob.
    while (owned.length >= MAX_BLOBS_PER_DEVICE) {
      const [oldestHandle] = owned.shift()!
      this.blobs.delete(oldestHandle)
    }
  }

  /**
   * Store a handshake blob. Sweeps expired blobs and enforces the per-device
   * cap before inserting. The server never sees the decryption key/plaintext —
   * only ciphertext + the deletion-key commitment + TTL metadata.
   */
  static storeBlob(params: {
    handle: string
    encryptedData: string
    commitment: string
    deviceId: string
    ttlMs?: number
  }): { expiresAt: number } {
    this.ensureInitialized()
    this.sweepExpiredBlobs()
    this.pruneDeviceOverflow(params.deviceId)

    const now = Date.now()
    const expiresAt = now + this.resolveTtlMs(params.ttlMs)

    this.blobs.set(params.handle, {
      encryptedData: params.encryptedData,
      commitment: params.commitment,
      deviceId: params.deviceId,
      createdAt: now,
      expiresAt,
    })

    this.saveBlobsToDisk()

    return { expiresAt }
  }

  /**
   * Fetch a blob's ciphertext by handle. Returns null if absent or expired
   * (an expired blob is swept and treated as gone).
   */
  static getBlob(handle: string): string | null {
    this.ensureInitialized()

    const data = this.blobs.get(handle)
    if (!data) return null

    if (data.expiresAt <= Date.now()) {
      this.blobs.delete(handle)
      this.saveBlobsToDisk()
      return null
    }

    return data.encryptedData
  }

  static hasBlob(handle: string): boolean {
    return this.getBlob(handle) !== null
  }

  /**
   * Authenticated, idempotent, replay-safe blob delete.
   *
   * The caller presents `(deletionKey, handle)`. We recompute
   * `SHA-256(deletionKey || handle)` and compare it constant-time against the
   * stored commitment. Binding the commitment to the handle means a captured
   * delete-proof cannot be replayed against a *different* blob later uploaded
   * under the same handle (its commitment will differ).
   *
   * - blob absent / already expired  -> "alreadyGone" (idempotent terminal)
   * - proof mismatches the commitment -> "forbidden" (blob left intact)
   * - proof matches                   -> "deleted"
   */
  static deleteBlob(handle: string, deletionKey: string): DeleteBlobResult {
    this.ensureInitialized()

    const data = this.blobs.get(handle)

    // Treat an expired blob as already gone (idempotent terminal).
    if (data && data.expiresAt <= Date.now()) {
      this.blobs.delete(handle)
      this.saveBlobsToDisk()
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

    this.blobs.delete(handle)
    this.saveBlobsToDisk()
    return "deleted"
  }

  static getBlobCount(): number {
    this.ensureInitialized()
    return this.blobs.size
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
    this.blobs.clear()
    this.initialized = false

    // Also remove disk files if they exist. Use `force` so a concurrent
    // clearAll() (parallel test workers share one process + data dir) that
    // already removed the file doesn't trip a TOCTOU ENOENT race between the
    // existence check and the unlink.
    fs.rmSync(this.dataFile, { force: true })
    fs.rmSync(this.blobFile, { force: true })
  }
}

export default PaylinkStore
