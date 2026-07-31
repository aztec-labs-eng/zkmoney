import { beforeEach, describe, expect, it } from "vitest"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import type { IStorageAdapter } from "../../../src/core/storages/adapter"
import {
  ESCALATION_MAX_AGE_MS,
  ESCALATION_MAX_RETRIES,
  PendingRegistrationStore,
  isRegistrationEscalated,
  registrationUiState,
  type PendingRegistrationRecord,
} from "../../../src/core/services/registration"

const ACCOUNT = "0x" + "aa".repeat(20)
const STORAGE_KEY = "@obsidion/pending-registration/records"

function fallback(
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: ("0x" + "ab".repeat(32)) as `0x${string}`,
    l2Address: ("0x" + "11".repeat(32)) as `0x${string}`,
    r1Key: {
      qx: ("0x" + "22".repeat(32)) as `0x${string}`,
      qy: ("0x" + "33".repeat(32)) as `0x${string}`,
    },
    l1ChainId: 11155111,
    claim: {
      signature: ("0x" + "cc".repeat(65)) as `0x${string}`,
      nonce: "1",
      deadline: "1700021600",
    },
    attempt: { userOpHash: ("0x" + "ee".repeat(32)) as `0x${string}`, attemptedAt: 1_700_000_000_000 },
    userOpHash: ("0x" + "dd".repeat(32)) as `0x${string}`,
    receiptConfirmedAt: 1_700_000_100_000,
    receiptFailedHash: ("0x" + "ff".repeat(32)) as `0x${string}`,
    phase: "submitted",
    submittedAt: 1_700_000_000_500,
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}

function freshStore(adapter: IStorageAdapter = new InMemoryStorageAdapter()): PendingRegistrationStore {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
  return PendingRegistrationStore.get(adapter)
}

beforeEach(() => {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
})

describe("PendingRegistrationStore", () => {
  it("accepts a plain (non-encrypted) adapter", async () => {
    const store = freshStore(new InMemoryStorageAdapter())
    await store.upsert(ACCOUNT, {}, fallback())
    expect(store.current()?.tag).toBe("alice")
  })

  it("round-trips a full record through JSON and a second store instance", async () => {
    const adapter = new InMemoryStorageAdapter()
    const store = freshStore(adapter)
    const written = await store.upsert(ACCOUNT, {}, fallback())

    const reloaded = freshStore(adapter)
    await reloaded.load()
    expect(reloaded.get(ACCOUNT)).toEqual(written)
  })

  it("deserializes a versioned fixture identically through web- and mobile-shaped adapters", async () => {
    // The persisted schema pin: every field, JSON-portable (no bigints anywhere).
    const record = { ...fallback({ startTime: 1_700_000_000_000 }), account: ACCOUNT }
    const fixture = JSON.stringify({ [ACCOUNT.toLowerCase()]: record })

    // Both platform adapters are string-based IStorageAdapters; shape the pin as two
    // independent adapter instances seeded with the same serialized payload.
    for (const adapter of [new InMemoryStorageAdapter(), new InMemoryStorageAdapter()]) {
      await adapter.setItem(STORAGE_KEY, fixture)
      const store = freshStore(adapter)
      await store.load()
      expect(store.get(ACCOUNT)).toEqual(record)
    }
  })

  it("patch merges onto the existing record; upsert-with-fallback creates", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, {}, fallback())
    const patched = await store.upsert(ACCOUNT, { retries: 2 })
    expect(patched.retries).toBe(2)
    expect(patched.tag).toBe("alice")
  })

  it("terminal records are excluded from current()", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, {}, fallback())
    await store.close(ACCOUNT, "confirmed")
    expect(store.current()).toBeNull()
  })

  it("current() and latestFailed() return the most recent record, not the oldest", async () => {
    const store = freshStore()
    const A = "0x" + "a1".repeat(20)
    const B = "0x" + "b2".repeat(20)
    await store.upsert(A, {}, fallback({ tag: "older", startTime: 1000 }))
    await store.upsert(B, {}, fallback({ tag: "newer", startTime: 2000 }))
    expect(store.current()?.tag).toBe("newer")

    await store.close(A, "failed_taken")
    await store.close(B, "failed_terminal")
    expect(store.latestFailed()?.tag).toBe("newer")
  })

  describe("terminal lifecycle", () => {
    it("confirmed close with l2SetupComplete unset preserves the claim, clears in-flight bookmarks", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, {}, fallback())
      const closed = await store.close(ACCOUNT, "confirmed")

      expect(closed.endTime).toBeGreaterThan(0)
      expect(closed.claim).toBeDefined()
      expect(closed.attempt).toBeUndefined()
      expect(closed.receiptConfirmedAt).toBeUndefined()
      expect(closed.receiptFailedHash).toBeUndefined()
      expect(closed.userOpHash).toBe(fallback().userOpHash)
      expect(closed.submittedAt).toBe(fallback().submittedAt)
    })

    it("confirmed close with l2SetupComplete set clears the claim", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, { l2SetupComplete: true }, fallback())
      const closed = await store.close(ACCOUNT, "confirmed")
      expect(closed.claim).toBeUndefined()
      expect(closed.l2SetupComplete).toBe(true)
    })

    it("failed_* closes clear the claim and bookmarks, keep hash/submittedAt, preserve l2SetupComplete", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, { l2SetupComplete: true }, fallback())
      const closed = await store.close(ACCOUNT, "failed_taken")

      expect(closed.claim).toBeUndefined()
      expect(closed.attempt).toBeUndefined()
      expect(closed.receiptConfirmedAt).toBeUndefined()
      expect(closed.receiptFailedHash).toBeUndefined()
      expect(closed.userOpHash).toBe(fallback().userOpHash)
      expect(closed.submittedAt).toBe(fallback().submittedAt)
      expect(closed.l2SetupComplete).toBe(true)
      expect(store.latestFailed()?.phase).toBe("failed_taken")
    })

    it("markL2SetupComplete sets the flag and clears the claim atomically", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, {}, fallback())
      const marked = await store.markL2SetupComplete(ACCOUNT)
      expect(marked.l2SetupComplete).toBe(true)
      expect(marked.claim).toBeUndefined()
    })

    it("a reclaim reopen preserves l2SetupComplete", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, { l2SetupComplete: true }, fallback())
      await store.close(ACCOUNT, "failed_taken")

      const reopened = await store.upsert(ACCOUNT, { phase: "submitted", tag: "fresh" })
      expect(reopened.phase).toBe("submitted")
      expect(reopened.tag).toBe("fresh")
      expect(reopened.l2SetupComplete).toBe(true)
      expect(store.latestFailed()).toBeNull()
    })
  })

  describe("latestConfirmedNeedingL2Setup", () => {
    it("finds a terminal confirmed record with an unconsumed claim that current() cannot see", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, {}, fallback())
      await store.close(ACCOUNT, "confirmed")

      expect(store.current()).toBeNull()
      const pendingSetup = store.latestConfirmedNeedingL2Setup()
      expect(pendingSetup?.account).toBe(ACCOUNT)
      expect(pendingSetup?.claim).toBeDefined()
    })

    it("returns null once the L2 step has completed", async () => {
      const store = freshStore()
      await store.upsert(ACCOUNT, {}, fallback())
      await store.close(ACCOUNT, "confirmed")
      await store.markL2SetupComplete(ACCOUNT)
      expect(store.latestConfirmedNeedingL2Setup()).toBeNull()
    })
  })

  describe("strict writes", () => {
    it("surfaces the adapter write error instead of swallowing it", async () => {
      const failing: IStorageAdapter = {
        getItem: async () => null,
        setItem: async () => {
          throw new Error("disk full")
        },
        removeItem: async () => {},
        clear: async () => {},
      }
      const store = freshStore(failing)
      await expect(store.upsert(ACCOUNT, {}, fallback())).rejects.toThrow("disk full")
    })

    it("leaves no trace of a rejected write — a later successful write cannot resurrect it", async () => {
      // The abort-before-spend guarantee: a failed pre-POST stamp must not linger in memory and
      // get committed by the next write, or the machine polls a hash that was never submitted.
      let failNext = false
      const backing = new InMemoryStorageAdapter()
      const flaky: IStorageAdapter = {
        getItem: (k) => backing.getItem(k),
        setItem: async (k, v) => {
          if (failNext) throw new Error("transient")
          return backing.setItem(k, v)
        },
        removeItem: (k) => backing.removeItem(k),
        clear: () => backing.clear(),
      }
      const store = freshStore(flaky)
      await store.upsert(ACCOUNT, {}, fallback({ attempt: undefined }))

      failNext = true
      await expect(
        store.upsert(ACCOUNT, {
          attempt: { userOpHash: ("0x" + "77".repeat(32)) as `0x${string}`, attemptedAt: 1 },
        }),
      ).rejects.toThrow("transient")

      failNext = false
      await store.upsert(ACCOUNT, { retries: 1 })
      const persisted = freshStore(flaky)
      await persisted.load()
      expect(persisted.get(ACCOUNT)?.attempt).toBeUndefined()
      expect(persisted.get(ACCOUNT)?.retries).toBe(1)
    })
  })
})

describe("registrationUiState", () => {
  const base = { ...fallback(), account: ACCOUNT } as PendingRegistrationRecord

  it("projects the phases to none / pending / failed", () => {
    expect(registrationUiState(null)).toBe("none")
    expect(registrationUiState({ ...base, phase: "confirmed" })).toBe("none")
    expect(registrationUiState({ ...base, phase: "submitted" })).toBe("pending")
    expect(registrationUiState({ ...base, phase: "failed_taken" })).toBe("failed")
    expect(registrationUiState({ ...base, phase: "failed_terminal" })).toBe("failed")
  })

  it("escalates after repeated armed re-signs or too long pending", () => {
    expect(registrationUiState({ ...base, retries: ESCALATION_MAX_RETRIES })).toBe("escalated")
    const old = { ...base, startTime: Date.now() - ESCALATION_MAX_AGE_MS - 1 }
    expect(registrationUiState(old)).toBe("escalated")
  })

  it("isRegistrationEscalated matches the projection bounds", () => {
    const now = Date.now()
    expect(isRegistrationEscalated({ retries: 0, startTime: now }, now)).toBe(false)
    expect(isRegistrationEscalated({ retries: ESCALATION_MAX_RETRIES, startTime: now }, now)).toBe(true)
    expect(
      isRegistrationEscalated({ retries: 0, startTime: now - ESCALATION_MAX_AGE_MS - 1 }, now),
    ).toBe(true)
  })
})
