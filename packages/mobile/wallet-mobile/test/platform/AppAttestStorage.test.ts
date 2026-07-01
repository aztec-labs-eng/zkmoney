import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockGrumpkinKey = vi.hoisted(() => ({
  storeGrumpkinKey: vi.fn().mockResolvedValue(undefined),
  loadGrumpkinKey: vi.fn().mockResolvedValue(null),
  grumpkinKeyExists: vi.fn().mockResolvedValue(false),
  deleteGrumpkinKey: vi.fn().mockResolvedValue(true),
}))

vi.mock("@obsidion/react-native-keys", () => ({
  SecureGrumpkinKey: mockGrumpkinKey,
}))

import { AppAttestStorage } from "../../src/platform/appAttest/AppAttestStorage"
import type { AppAttestEnrollment } from "../../src/platform/appAttest/AppAttestStorage"
import { getUtcDateInt } from "../../src/platform/fees/dateUtils"
import { InMemoryStorage } from "../helpers/InMemoryStorage"

const KEY_ENROLLMENT = "@obsidion/app-attest/enrollment"
const KEY_SPONSOR_STATE = "@obsidion/sponsor-zk/state"
const KEY_PROOF_CACHE = "@obsidion/sponsor-zk/proof-fields"
const KEY_TX_INDEXES = "@obsidion/sponsor-zk/tx-indexes"
const KEY_TAG_KEY_ID = "@obsidion/app-attest/tag-key-id"
const KEY_ACCOUNT_KEY_ID = "@obsidion/app-attest/account-key-id"
const LEGACY_TAG_KEY = "app_attest_key_id"

function utcDateKey(d: Date): number {
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
}

function freshStore(): { adapter: InMemoryStorage; storage: AppAttestStorage } {
  AppAttestStorage.resetForTests()
  vi.clearAllMocks()
  mockGrumpkinKey.grumpkinKeyExists.mockResolvedValue(false)
  mockGrumpkinKey.loadGrumpkinKey.mockResolvedValue(null)
  mockGrumpkinKey.storeGrumpkinKey.mockResolvedValue(undefined)
  mockGrumpkinKey.deleteGrumpkinKey.mockResolvedValue(true)
  const adapter = new InMemoryStorage()
  return { adapter, storage: AppAttestStorage.get(adapter) }
}

const sampleEnrollment: AppAttestEnrollment = {
  attestKeyId: "key-abc",
  grumpkinPrivKey: "deadbeef",
  grumpkinPkX: "0x01",
  grumpkinPkY: "0x02",
  tpkMHash: "0x03",
}

const sampleProof = {
  vkeyHash: "0xdeadbeef",
  vkeyFields: ["0xaaaa", "0xbbbb"],
  proofFields: ["0x01", "0x02", "0x03"],
  publicInputs: ["0x04", "0x05", "0x06", "0x07"],
}

describe("AppAttestStorage singleton", () => {
  beforeEach(() => {
    AppAttestStorage.resetForTests()
  })

  it("throws when first get() is called without an adapter", () => {
    expect(() => AppAttestStorage.get()).toThrow(/requires a storage adapter/)
  })

  it("returns the same instance across subsequent calls", () => {
    const adapter = new InMemoryStorage()
    const a = AppAttestStorage.get(adapter)
    const b = AppAttestStorage.get()
    expect(a).toBe(b)
  })

  it("resetForTests only runs in NODE_ENV=test", () => {
    const original = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      expect(() => AppAttestStorage.resetForTests()).toThrow(/only available in test/)
    } finally {
      process.env.NODE_ENV = original
    }
  })
})

describe("AppAttestStorage.enrollment", () => {
  it("round-trips enrollment JSON", async () => {
    const { storage } = freshStore()
    expect(await storage.getEnrollment()).toBeNull()
    await storage.saveEnrollment(sampleEnrollment)
    expect(await storage.getEnrollment()).toEqual(sampleEnrollment)
  })

  it("isEnrolled reports true only when enrollment AND Keychain key exist", async () => {
    const { storage } = freshStore()
    expect(await storage.isEnrolled()).toBe(false)

    await storage.saveEnrollment(sampleEnrollment)
    // No key in Keychain → still not enrolled
    expect(await storage.isEnrolled()).toBe(false)

    // Key in Keychain → enrolled
    mockGrumpkinKey.grumpkinKeyExists.mockResolvedValue(true)
    expect(await storage.isEnrolled()).toBe(true)
  })

  it("getEnrollment returns null when stored JSON is corrupt", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(KEY_ENROLLMENT, "{not valid json")
    expect(await storage.getEnrollment()).toBeNull()
  })

  it("getEnrollment returns null for legacy enrollments missing tpkMHash", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(
      KEY_ENROLLMENT,
      JSON.stringify({
        attestKeyId: "key-abc",
        grumpkinPrivKey: "deadbeef",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
      }),
    )
    expect(await storage.getEnrollment()).toBeNull()
    expect(await storage.isEnrolled()).toBe(false)
  })
})

describe("AppAttestStorage.enrollment state", () => {
  it("defaults to idle when nothing is stored", async () => {
    const { storage } = freshStore()
    expect(await storage.getEnrollmentState()).toBe("idle")
  })

  it("round-trips every valid state", async () => {
    const { storage } = freshStore()
    for (const s of ["enrolling", "enrolled", "error", "idle"] as const) {
      await storage.setEnrollmentState(s)
      expect(await storage.getEnrollmentState()).toBe(s)
    }
  })

  it("falls back to idle when the stored value is an unknown string", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(KEY_SPONSOR_STATE, "junk")
    expect(await storage.getEnrollmentState()).toBe("idle")
  })
})

describe("AppAttestStorage.proof cache", () => {
  it("returns null when no proof is cached", async () => {
    const { storage } = freshStore()
    expect(await storage.getCachedProof()).toBeNull()
  })

  it("round-trips the consolidated proof blob", async () => {
    const { storage } = freshStore()
    await storage.setCachedProof(sampleProof)
    expect(await storage.getCachedProof()).toEqual(sampleProof)
  })

  it("returns null when the cache is corrupt", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(KEY_PROOF_CACHE, "{nope")
    expect(await storage.getCachedProof()).toBeNull()
  })

  it("returns null when the stored shape is missing required fields (legacy untagged cache)", async () => {
    const { adapter, storage } = freshStore()
    // Legacy shape: bare string[] without vkeyHash wrapper
    await adapter.setItem(KEY_PROOF_CACHE, JSON.stringify(["0x01", "0x02"]))
    expect(await storage.getCachedProof()).toBeNull()
  })

  it("returns null when vkeyHash is not a string", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(
      KEY_PROOF_CACHE,
      JSON.stringify({ vkeyHash: 123, vkeyFields: [], proofFields: [], publicInputs: [] }),
    )
    expect(await storage.getCachedProof()).toBeNull()
  })
})

describe("AppAttestStorage.tx indexes", () => {
  let DATE_TODAY: number
  let DATE_TOMORROW: number

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(Date.UTC(2026, 3, 17, 12, 0, 0)))
    DATE_TODAY = getUtcDateInt()
    DATE_TOMORROW = utcDateKey(
      new Date(Date.UTC(2026, 3, 18, 0, 0, 0)),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("defaults to 0 when no index is stored", async () => {
    const { storage } = freshStore()
    expect(await storage.getTxIndex(DATE_TODAY)).toBe(0)
  })

  it("round-trips the index for the current UTC day", async () => {
    const { storage } = freshStore()
    await storage.setTxIndex(7)
    expect(await storage.getTxIndex(DATE_TODAY)).toBe(7)
  })

  it("returns 0 for a new date after a previous day was persisted (today-only semantics)", async () => {
    const { storage } = freshStore()
    await storage.setTxIndex(5)
    expect(await storage.getTxIndex(DATE_TOMORROW)).toBe(0)
  })

  it("returns 0 when the stored value is corrupt", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(KEY_TX_INDEXES, "{broken")
    expect(await storage.getTxIndex(DATE_TODAY)).toBe(0)
  })

})

describe("AppAttestStorage.tag key", () => {
  it("round-trips and clears the tag key id", async () => {
    const { storage } = freshStore()
    expect(await storage.getTagKeyId()).toBeNull()
    await storage.saveTagKeyId("tag-key-1")
    expect(await storage.getTagKeyId()).toBe("tag-key-1")
    await storage.clearTagKey()
    expect(await storage.getTagKeyId()).toBeNull()
  })

  it("migrates the legacy tag key into the centralized key once", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(LEGACY_TAG_KEY, "legacy-id")
    await storage.migrateTagKeyFromAsyncStorage()

    expect(await adapter.getItem(KEY_TAG_KEY_ID)).toBe("legacy-id")
    expect(await adapter.getItem(LEGACY_TAG_KEY)).toBeNull()
  })

  it("does not overwrite an existing centralized key during migration", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(KEY_TAG_KEY_ID, "current-id")
    await adapter.setItem(LEGACY_TAG_KEY, "legacy-id")

    await storage.migrateTagKeyFromAsyncStorage()

    expect(await adapter.getItem(KEY_TAG_KEY_ID)).toBe("current-id")
    // Legacy remains untouched because migration short-circuited
    expect(await adapter.getItem(LEGACY_TAG_KEY)).toBe("legacy-id")
  })
})

describe("AppAttestStorage.account key", () => {
  it("round-trips and clears the account-service key id", async () => {
    const { storage } = freshStore()
    expect(await storage.getAccountKeyId()).toBeNull()
    await storage.saveAccountKeyId("acct-key-1")
    expect(await storage.getAccountKeyId()).toBe("acct-key-1")
    await storage.clearAccountKey()
    expect(await storage.getAccountKeyId()).toBeNull()
  })

  it("keeps the account key and the tag key in separate slots", async () => {
    const { storage } = freshStore()
    await storage.saveTagKeyId("tag-1")
    await storage.saveAccountKeyId("acct-1")
    expect(await storage.getTagKeyId()).toBe("tag-1")
    expect(await storage.getAccountKeyId()).toBe("acct-1")
    // Clearing the account key must not disturb the tag key
    await storage.clearAccountKey()
    expect(await storage.getTagKeyId()).toBe("tag-1")
    expect(await storage.getAccountKeyId()).toBeNull()
  })
})

describe("AppAttestStorage.migrateGrumpkinKeyToKeychain", () => {
  it("migrates grumpkinPrivKey from AsyncStorage to Keychain", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(
      KEY_ENROLLMENT,
      JSON.stringify({
        attestKeyId: "key-abc",
        grumpkinPrivKey: "deadbeef",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      }),
    )

    await storage.migrateGrumpkinKeyToKeychain()

    expect(mockGrumpkinKey.storeGrumpkinKey).toHaveBeenCalledWith("deadbeef")
    const updated = JSON.parse((await adapter.getItem(KEY_ENROLLMENT))!)
    expect(updated.grumpkinPrivKey).toBeUndefined()
    expect(updated.attestKeyId).toBe("key-abc")
  })

  it("skips Keychain write but still strips AsyncStorage when key is already in Keychain (crash recovery)", async () => {
    const { adapter, storage } = freshStore()
    mockGrumpkinKey.grumpkinKeyExists.mockResolvedValue(true)
    await adapter.setItem(
      KEY_ENROLLMENT,
      JSON.stringify({
        attestKeyId: "key-abc",
        grumpkinPrivKey: "deadbeef",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      }),
    )

    await storage.migrateGrumpkinKeyToKeychain()

    expect(mockGrumpkinKey.storeGrumpkinKey).not.toHaveBeenCalled()
    const updated = JSON.parse((await adapter.getItem(KEY_ENROLLMENT))!)
    expect(updated.grumpkinPrivKey).toBeUndefined()
    expect(updated.attestKeyId).toBe("key-abc")
  })

  it("does not throw when grumpkinKeyExists fails (non-fatal)", async () => {
    const { adapter, storage } = freshStore()
    mockGrumpkinKey.grumpkinKeyExists.mockRejectedValue(new Error("Keychain unavailable"))
    await adapter.setItem(
      KEY_ENROLLMENT,
      JSON.stringify({
        attestKeyId: "key-abc",
        grumpkinPrivKey: "deadbeef",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      }),
    )

    await expect(storage.migrateGrumpkinKeyToKeychain()).resolves.toBeUndefined()
  })

  it("no-ops when no enrollment exists", async () => {
    const { storage } = freshStore()
    await storage.migrateGrumpkinKeyToKeychain()
    expect(mockGrumpkinKey.storeGrumpkinKey).not.toHaveBeenCalled()
  })

  it("no-ops when enrollment blob has no grumpkinPrivKey (already migrated)", async () => {
    const { adapter, storage } = freshStore()
    await adapter.setItem(
      KEY_ENROLLMENT,
      JSON.stringify({
        attestKeyId: "key-abc",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      }),
    )

    await storage.migrateGrumpkinKeyToKeychain()
    expect(mockGrumpkinKey.storeGrumpkinKey).not.toHaveBeenCalled()
  })
})

describe("AppAttestStorage.clearAll", () => {
  it("removes every owned key and deletes Grumpkin key from Keychain", async () => {
    const { adapter, storage } = freshStore()

    await storage.saveEnrollment(sampleEnrollment)
    await storage.setEnrollmentState("enrolled")
    await storage.setCachedProof(sampleProof)
    await storage.setTxIndex(3)
    await storage.saveTagKeyId("tag-1")
    await storage.saveAccountKeyId("acct-1")

    await storage.clearAll()

    for (const k of [
      KEY_ENROLLMENT,
      KEY_SPONSOR_STATE,
      KEY_PROOF_CACHE,
      KEY_TX_INDEXES,
      KEY_TAG_KEY_ID,
      KEY_ACCOUNT_KEY_ID,
    ]) {
      expect(await adapter.getItem(k)).toBeNull()
    }
    expect(mockGrumpkinKey.deleteGrumpkinKey).toHaveBeenCalledTimes(1)
  })
})
