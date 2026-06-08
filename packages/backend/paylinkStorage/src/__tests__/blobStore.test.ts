import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import PaylinkStore from "../paylinkStore.js"

// Helpers ------------------------------------------------------------------

const randomHex = (bytes: number) => crypto.randomBytes(bytes).toString("hex")

const makeBlob = (overrides: Partial<{ ttlMs: number }> = {}) => {
  const handle = randomHex(16) // 128-bit
  const deletionKey = randomHex(16)
  const commitment = PaylinkStore.computeCommitment(deletionKey, handle)
  const encryptedData = Buffer.from("A".repeat(50)).toString("base64")
  return {
    handle,
    deletionKey,
    commitment,
    encryptedData,
    ttlMs: overrides.ttlMs,
  }
}

describe("PaylinkStore — handshake blobs", () => {
  beforeEach(() => {
    PaylinkStore.clearAll()
  })

  afterEach(() => {
    PaylinkStore.clearAll()
    vi.useRealTimers()
  })

  describe("store + fetch", () => {
    it("stores a blob and fetches its ciphertext back", () => {
      const b = makeBlob()
      PaylinkStore.storeBlob(b)

      expect(PaylinkStore.getBlob(b.handle)).toBe(b.encryptedData)
      expect(PaylinkStore.hasBlob(b.handle)).toBe(true)
    })

    it("returns null for an unknown handle", () => {
      expect(PaylinkStore.getBlob(randomHex(16))).toBeNull()
    })

    it("returns an expiresAt in the future", () => {
      const b = makeBlob()
      const before = Date.now()
      const { expiresAt } = PaylinkStore.storeBlob(b)
      expect(expiresAt).toBeGreaterThan(before)
    })

    it("loads legacy disk blobs with deviceId and saves them back without it", () => {
      const b = makeBlob()
      const dataDir = path.join(process.cwd(), "data", process.env.NETWORK || "sandbox")
      const blobFile = path.join(dataDir, "blobs.json")
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(
        blobFile,
        JSON.stringify({
          [b.handle]: {
            encryptedData: b.encryptedData,
            commitment: b.commitment,
            createdAt: Date.now(),
            expiresAt: Date.now() + 60 * 60 * 1000,
            deviceId: "legacy-device",
          },
        }),
      )

      expect(PaylinkStore.getBlob(b.handle)).toBe(b.encryptedData)

      PaylinkStore.storeBlob(makeBlob())
      const saved = JSON.parse(fs.readFileSync(blobFile, "utf8"))
      expect(saved[b.handle]).not.toHaveProperty("deviceId")
    })
  })

  describe("authenticated delete", () => {
    it("deletes with the valid (deletionKey, handle) proof; subsequent fetch is gone", () => {
      const b = makeBlob()
      PaylinkStore.storeBlob(b)

      expect(PaylinkStore.deleteBlob(b.handle, b.deletionKey)).toBe("deleted")
      expect(PaylinkStore.getBlob(b.handle)).toBeNull()
    })

    it("is idempotent: re-deleting an already-gone blob is terminal, not an error", () => {
      const b = makeBlob()
      PaylinkStore.storeBlob(b)

      expect(PaylinkStore.deleteBlob(b.handle, b.deletionKey)).toBe("deleted")
      expect(PaylinkStore.deleteBlob(b.handle, b.deletionKey)).toBe("alreadyGone")
    })

    it("rejects a wrong deletion key and leaves the blob intact", () => {
      const b = makeBlob()
      PaylinkStore.storeBlob(b)

      const wrongKey = randomHex(16)
      expect(PaylinkStore.deleteBlob(b.handle, wrongKey)).toBe("forbidden")
      expect(PaylinkStore.getBlob(b.handle)).toBe(b.encryptedData)
    })

    it("rejects a replayed proof against a NEW blob re-uploaded under the same handle", () => {
      // Mint blob #1, capture its (handle, deletionKey).
      const b1 = makeBlob()
      PaylinkStore.storeBlob(b1)
      PaylinkStore.deleteBlob(b1.handle, b1.deletionKey)

      // A NEW blob is uploaded under the SAME handle with a DIFFERENT key.
      const newDeletionKey = randomHex(16)
      const b2 = {
        handle: b1.handle,
        deletionKey: newDeletionKey,
        commitment: PaylinkStore.computeCommitment(newDeletionKey, b1.handle),
        encryptedData: Buffer.from("B".repeat(50)).toString("base64"),
      }
      PaylinkStore.storeBlob(b2)

      // Replaying b1's captured proof must NOT delete b2.
      expect(PaylinkStore.deleteBlob(b1.handle, b1.deletionKey)).toBe("forbidden")
      expect(PaylinkStore.getBlob(b1.handle)).toBe(b2.encryptedData)

      // The genuine new key still works.
      expect(PaylinkStore.deleteBlob(b2.handle, b2.deletionKey)).toBe("deleted")
    })
  })

  describe("TTL expiry", () => {
    it("auto-expires a blob past its TTL (fetch returns null)", () => {
      vi.useFakeTimers()
      const b = makeBlob({ ttlMs: 60 * 1000 }) // 1 minute
      PaylinkStore.storeBlob(b)

      expect(PaylinkStore.getBlob(b.handle)).toBe(b.encryptedData)

      vi.advanceTimersByTime(61 * 1000)
      expect(PaylinkStore.getBlob(b.handle)).toBeNull()
    })

    it("sweepExpiredBlobs removes expired entries and leaves live ones", () => {
      vi.useFakeTimers()
      const shortLived = makeBlob({ ttlMs: 60 * 1000 })
      const longLived = makeBlob({ ttlMs: 60 * 60 * 1000 })
      PaylinkStore.storeBlob(shortLived)
      PaylinkStore.storeBlob(longLived)

      vi.advanceTimersByTime(61 * 1000)
      const swept = PaylinkStore.sweepExpiredBlobs()

      expect(swept).toBe(1)
      expect(PaylinkStore.hasBlob(shortLived.handle)).toBe(false)
      expect(PaylinkStore.hasBlob(longLived.handle)).toBe(true)
    })

    it("delete of an expired blob reports alreadyGone (idempotent terminal)", () => {
      vi.useFakeTimers()
      const b = makeBlob({ ttlMs: 60 * 1000 })
      PaylinkStore.storeBlob(b)

      vi.advanceTimersByTime(61 * 1000)
      expect(PaylinkStore.deleteBlob(b.handle, b.deletionKey)).toBe("alreadyGone")
    })

    it("clamps an over-long TTL to the maximum", () => {
      const b = makeBlob({ ttlMs: 365 * 24 * 60 * 60 * 1000 }) // 1 year
      const before = Date.now()
      const { expiresAt } = PaylinkStore.storeBlob(b)
      // Should be clamped to <= 7 days from now.
      expect(expiresAt - before).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000 + 5)
    })
  })

  it("does not interfere with legacy paylink store/fetch", () => {
    PaylinkStore.storePaylink("a1b2c3d4e5f6789012345678abcd", "legacyData")
    const b = makeBlob()
    PaylinkStore.storeBlob(b)

    expect(PaylinkStore.getPaylink("a1b2c3d4e5f6789012345678abcd")).toBe("legacyData")
    expect(PaylinkStore.getBlob(b.handle)).toBe(b.encryptedData)
  })
})
