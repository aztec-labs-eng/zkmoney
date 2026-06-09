import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import PaylinkStore from "../paylinkStore.js"

// Helpers ------------------------------------------------------------------

const randomHex = (bytes: number) => crypto.randomBytes(bytes).toString("hex")

const makeConnect = (overrides: Partial<{ ttlMs: number }> = {}) => {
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

describe("PaylinkStore — handshake connects", () => {
  beforeEach(() => {
    PaylinkStore.clearAll()
  })

  afterEach(() => {
    PaylinkStore.clearAll()
    vi.useRealTimers()
  })

  describe("store + fetch", () => {
    it("stores a connect and fetches its ciphertext back", () => {
      const b = makeConnect()
      PaylinkStore.storeConnect(b)

      expect(PaylinkStore.getConnect(b.handle)).toBe(b.encryptedData)
      expect(PaylinkStore.hasConnect(b.handle)).toBe(true)
    })

    it("returns null for an unknown handle", () => {
      expect(PaylinkStore.getConnect(randomHex(16))).toBeNull()
    })

    it("returns an expiresAt in the future", () => {
      const b = makeConnect()
      const before = Date.now()
      const { expiresAt } = PaylinkStore.storeConnect(b)
      expect(expiresAt).toBeGreaterThan(before)
    })

    it("persists connects to connects.json", () => {
      const b = makeConnect()
      const dataDir = path.join(process.cwd(), "data", process.env.NETWORK || "sandbox")
      const connectFile = path.join(dataDir, "connects.json")

      PaylinkStore.storeConnect(b)

      expect(fs.existsSync(connectFile)).toBe(true)
      const saved = JSON.parse(fs.readFileSync(connectFile, "utf8"))
      expect(saved[b.handle]).toMatchObject({
        encryptedData: b.encryptedData,
        commitment: b.commitment,
      })
    })
  })

  describe("authenticated delete", () => {
    it("deletes with the valid (deletionKey, handle) proof; subsequent fetch is gone", () => {
      const b = makeConnect()
      PaylinkStore.storeConnect(b)

      expect(PaylinkStore.deleteConnect(b.handle, b.deletionKey)).toBe("deleted")
      expect(PaylinkStore.getConnect(b.handle)).toBeNull()
    })

    it("is idempotent: re-deleting an already-gone connect is terminal, not an error", () => {
      const b = makeConnect()
      PaylinkStore.storeConnect(b)

      expect(PaylinkStore.deleteConnect(b.handle, b.deletionKey)).toBe("deleted")
      expect(PaylinkStore.deleteConnect(b.handle, b.deletionKey)).toBe("alreadyGone")
    })

    it("rejects a wrong deletion key and leaves the connect intact", () => {
      const b = makeConnect()
      PaylinkStore.storeConnect(b)

      const wrongKey = randomHex(16)
      expect(PaylinkStore.deleteConnect(b.handle, wrongKey)).toBe("forbidden")
      expect(PaylinkStore.getConnect(b.handle)).toBe(b.encryptedData)
    })

    it("rejects a replayed proof against a NEW connect re-uploaded under the same handle", () => {
      // Mint connect #1, capture its (handle, deletionKey).
      const b1 = makeConnect()
      PaylinkStore.storeConnect(b1)
      PaylinkStore.deleteConnect(b1.handle, b1.deletionKey)

      // A NEW connect is uploaded under the SAME handle with a DIFFERENT key.
      const newDeletionKey = randomHex(16)
      const b2 = {
        handle: b1.handle,
        deletionKey: newDeletionKey,
        commitment: PaylinkStore.computeCommitment(newDeletionKey, b1.handle),
        encryptedData: Buffer.from("B".repeat(50)).toString("base64"),
      }
      PaylinkStore.storeConnect(b2)

      // Replaying b1's captured proof must NOT delete b2.
      expect(PaylinkStore.deleteConnect(b1.handle, b1.deletionKey)).toBe("forbidden")
      expect(PaylinkStore.getConnect(b1.handle)).toBe(b2.encryptedData)

      // The genuine new key still works.
      expect(PaylinkStore.deleteConnect(b2.handle, b2.deletionKey)).toBe("deleted")
    })
  })

  describe("TTL expiry", () => {
    it("auto-expires a connect past its TTL (fetch returns null)", () => {
      vi.useFakeTimers()
      const b = makeConnect({ ttlMs: 60 * 1000 }) // 1 minute
      PaylinkStore.storeConnect(b)

      expect(PaylinkStore.getConnect(b.handle)).toBe(b.encryptedData)

      vi.advanceTimersByTime(61 * 1000)
      expect(PaylinkStore.getConnect(b.handle)).toBeNull()
    })

    it("sweepExpiredConnects removes expired entries and leaves live ones", () => {
      vi.useFakeTimers()
      const shortLived = makeConnect({ ttlMs: 60 * 1000 })
      const longLived = makeConnect({ ttlMs: 60 * 60 * 1000 })
      PaylinkStore.storeConnect(shortLived)
      PaylinkStore.storeConnect(longLived)

      vi.advanceTimersByTime(61 * 1000)
      const swept = PaylinkStore.sweepExpiredConnects()

      expect(swept).toBe(1)
      expect(PaylinkStore.hasConnect(shortLived.handle)).toBe(false)
      expect(PaylinkStore.hasConnect(longLived.handle)).toBe(true)
    })

    it("delete of an expired connect reports alreadyGone (idempotent terminal)", () => {
      vi.useFakeTimers()
      const b = makeConnect({ ttlMs: 60 * 1000 })
      PaylinkStore.storeConnect(b)

      vi.advanceTimersByTime(61 * 1000)
      expect(PaylinkStore.deleteConnect(b.handle, b.deletionKey)).toBe("alreadyGone")
    })

    it("clamps an over-long TTL to the maximum", () => {
      const b = makeConnect({ ttlMs: 365 * 24 * 60 * 60 * 1000 }) // 1 year
      const before = Date.now()
      const { expiresAt } = PaylinkStore.storeConnect(b)
      // Should be clamped to <= 7 days from now.
      expect(expiresAt - before).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000 + 5)
    })
  })

  it("does not interfere with legacy paylink store/fetch", () => {
    PaylinkStore.storePaylink("a1b2c3d4e5f6789012345678abcd", "legacyData")
    const b = makeConnect()
    PaylinkStore.storeConnect(b)

    expect(PaylinkStore.getPaylink("a1b2c3d4e5f6789012345678abcd")).toBe("legacyData")
    expect(PaylinkStore.getConnect(b.handle)).toBe(b.encryptedData)
  })
})
