import { beforeEach, describe, expect, it } from "vitest"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { EncryptedStorageAdapter } from "../../../src/core/storages/EncryptedStorageAdapter"
import type { CryptoProvider } from "../../../src/core/storages/CryptoProvider"
import {
  ESCALATION_MAX_AGE_MS,
  ESCALATION_MAX_EXPIRIES,
  PendingRegistrationStore,
  registrationUiState,
  type PendingRegistrationRecord,
} from "../../../src/core/services/registration"

function passThroughProvider(): CryptoProvider {
  return {
    async encrypt(p) {
      return p
    },
    async decrypt(c) {
      return c
    },
    keyAvailable() {
      return true
    },
    onKeyChanged() {
      return () => {}
    },
  }
}

const ACCOUNT = "0x" + "aa".repeat(20)

function fallback(over: Partial<PendingRegistrationRecord> = {}): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    name: "alice.zk.money",
    nameHash: "0x" + "ab".repeat(32),
    l2Address: "0x" + "11".repeat(32),
    r1KeyUsed: true,
    phase: "submitted",
    signedOp: { sender: ACCOUNT, signature: "0x" + "cc".repeat(65) },
    userOpHash: "0x" + "dd".repeat(32),
    validUntil: 1_700_014_400,
    domainDeadline: 1_700_021_600,
    consecutiveExpiries: 0,
    startTime: Date.now(),
    ...over,
  }
}

function freshStore(): PendingRegistrationStore {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
  const adapter = new EncryptedStorageAdapter(new InMemoryStorageAdapter(), passThroughProvider())
  return PendingRegistrationStore.get(adapter)
}

beforeEach(() => {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
})

describe("PendingRegistrationStore", () => {
  it("rejects a plain (non-encrypted) adapter on first get()", () => {
    expect(() => PendingRegistrationStore.get(new InMemoryStorageAdapter())).toThrow(
      /EncryptedStorageAdapter/,
    )
  })

  it("round-trips a record and exposes it as current()", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, { phase: "submitted" }, fallback())
    expect(store.current()?.tag).toBe("alice")
    expect(store.get(ACCOUNT)?.signedOp).toBeDefined()
  })

  it("terminal close stamps endTime and redacts the signed op", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, { phase: "submitted" }, fallback())
    const closed = await store.close(ACCOUNT, "failed_taken")
    expect(closed.endTime).toBeGreaterThan(0)
    expect(closed.signedOp).toBeUndefined()
    expect(closed.userOpHash).toBeUndefined()
    expect(store.current()).toBeNull()
    expect(store.latestFailed()?.phase).toBe("failed_taken")
  })

  it("confirmed close leaves no failure surfaced", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, { phase: "submitted" }, fallback())
    await store.close(ACCOUNT, "confirmed")
    expect(store.current()).toBeNull()
    expect(store.latestFailed()).toBeNull()
  })

  it("current() and latestFailed() return the most recent record, not the oldest", async () => {
    const store = freshStore()
    const A = "0x" + "a1".repeat(20)
    const B = "0x" + "b2".repeat(20)
    await store.upsert(A, {}, { ...fallback(), tag: "older", startTime: 1000 })
    await store.upsert(B, {}, { ...fallback(), tag: "newer", startTime: 2000 })
    expect(store.current()?.tag).toBe("newer")

    await store.close(A, "failed_taken")
    await store.close(B, "failed_terminal")
    expect(store.latestFailed()?.tag).toBe("newer")
  })

  it("a re-claim after a terminal failure reopens the account's record", async () => {
    const store = freshStore()
    await store.upsert(ACCOUNT, { phase: "submitted" }, fallback())
    await store.close(ACCOUNT, "failed_taken")
    expect(store.current()).toBeNull()

    // The onboarding session's full-reset upsert reopens the same account key.
    await store.upsert(ACCOUNT, { phase: "submitted", tag: "fresh", signedOp: undefined }, fallback())
    const reopened = store.current()
    expect(reopened?.phase).toBe("submitted")
    expect(reopened?.tag).toBe("fresh")
    expect(store.latestFailed()).toBeNull()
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

  it("escalates after repeated expiries or too long pending", () => {
    expect(
      registrationUiState({ ...base, consecutiveExpiries: ESCALATION_MAX_EXPIRIES }),
    ).toBe("escalated")
    const old = { ...base, startTime: Date.now() - ESCALATION_MAX_AGE_MS - 1 }
    expect(registrationUiState(old)).toBe("escalated")
  })
})
