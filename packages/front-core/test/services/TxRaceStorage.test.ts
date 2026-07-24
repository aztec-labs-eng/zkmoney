import { beforeEach, describe, expect, it, vi } from "vitest"

import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"
import { EncryptedStorageAdapter } from "../../src/core/storages/EncryptedStorageAdapter"
import type { CryptoProvider } from "../../src/core/storages/CryptoProvider"
import {
  TxRaceStorage,
  type TxRaceRecord,
} from "../../src/core/services/transactions/TxRaceStorage"

// ---------------------------------------------------------------------------
// Helpers — mirror PendingTxStore.test.ts scaffolding
// ---------------------------------------------------------------------------

/**
 * Identity-cipher CryptoProvider — preserves plaintext on the wire so tests
 * can assert round-trip without re-implementing AEAD.
 */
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

/**
 * XOR-based provider — masks plaintext with a fixed key so the inner
 * IStorageAdapter sees ciphertext, not plaintext.
 */
function xorProvider(keyHex: string): CryptoProvider {
  const key = new Uint8Array(keyHex.length / 2)
  for (let i = 0; i < key.length; i++) {
    key[i] = parseInt(keyHex.substring(i * 2, i * 2 + 2), 16)
  }
  function transform(bytes: Uint8Array): Uint8Array {
    const out = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ key[i % key.length]
    return out
  }
  return {
    async encrypt(plaintext) {
      const pt = new TextEncoder().encode(plaintext)
      const ct = transform(pt)
      let hex = ""
      for (const b of ct) hex += b.toString(16).padStart(2, "0")
      return hex
    },
    async decrypt(ciphertext) {
      const ct = new Uint8Array(ciphertext.length / 2)
      for (let i = 0; i < ct.length; i++) {
        ct[i] = parseInt(ciphertext.substring(i * 2, i * 2 + 2), 16)
      }
      const pt = transform(ct)
      return new TextDecoder().decode(pt)
    },
    keyAvailable() {
      return true
    },
    onKeyChanged() {
      return () => {}
    },
  }
}

function makeRaceRecord(overrides: Partial<TxRaceRecord> = {}): TxRaceRecord {
  const submittedAt = overrides.submittedAt ?? Date.now()
  return {
    originalTxHash: overrides.originalTxHash ?? "0x" + "11".repeat(32),
    replacementTxHash: overrides.replacementTxHash ?? "0x" + "22".repeat(32),
    kind: overrides.kind ?? "cancel",
    feeMultiplier: overrides.feeMultiplier ?? 2.5,
    status: overrides.status ?? "submitting",
    submittedAt,
    deadlineAt: overrides.deadlineAt ?? submittedAt + 90_000,
    ...(overrides.terminalState !== undefined ? { terminalState: overrides.terminalState } : {}),
    ...(overrides.errorReason !== undefined ? { errorReason: overrides.errorReason } : {}),
    ...(overrides.terminalAt !== undefined ? { terminalAt: overrides.terminalAt } : {}),
  }
}

function newStorage() {
  resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  const inner = new InMemoryStorageAdapter()
  const adapter = new EncryptedStorageAdapter(inner, passThroughProvider())
  const store = TxRaceStorage.get(adapter)
  return { store, inner, adapter }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("TxRaceStorage — construction and brand check", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  it("rejects a plain (unwrapped) IStorageAdapter", () => {
    const inner = new InMemoryStorageAdapter()
    expect(() => TxRaceStorage.get(inner)).toThrow(/EncryptedStorageAdapter/)
  })

  it("throws when first call has no adapter", () => {
    expect(() => TxRaceStorage.get()).toThrow(/requires a storage adapter/)
  })

  it("returns the same instance on subsequent get() calls", () => {
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, passThroughProvider())
    const a = TxRaceStorage.get(adapter)
    const b = TxRaceStorage.get()
    expect(a).toBe(b)
  })
})

describe("TxRaceStorage — round-trip", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  it("create + get round-trips a record", async () => {
    const { store } = newStorage()
    await store.load()
    const record = makeRaceRecord({ originalTxHash: "0x" + "aa".repeat(32) })
    await store.create(record)

    const got = store.get(record.originalTxHash)
    expect(got).not.toBeNull()
    expect(got!.originalTxHash).toBe(record.originalTxHash)
    expect(got!.kind).toBe("cancel")
    expect(got!.feeMultiplier).toBe(2.5)
    expect(got!.status).toBe("submitting")
  })

  it("get returns null for a missing hash", async () => {
    const { store } = newStorage()
    await store.load()
    expect(store.get("0x" + "00".repeat(32))).toBeNull()
  })

  it("get is case-insensitive on the original tx hash", async () => {
    const { store } = newStorage()
    await store.load()
    const record = makeRaceRecord({ originalTxHash: "0x" + "AB".repeat(32) })
    await store.create(record)
    expect(store.get("0x" + "ab".repeat(32))).not.toBeNull()
    expect(store.get("0x" + "AB".repeat(32))).not.toBeNull()
  })

  it("list returns all records", async () => {
    const { store } = newStorage()
    await store.load()
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "11".repeat(32) }))
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "22".repeat(32) }))
    const list = store.list()
    expect(list.length).toBe(2)
    const hashes = list.map((r) => r.originalTxHash)
    expect(hashes).toContain("0x" + "11".repeat(32))
    expect(hashes).toContain("0x" + "22".repeat(32))
  })

  it("patch updates fields (submitting → racing, terminalState set)", async () => {
    const { store } = newStorage()
    await store.load()
    const record = makeRaceRecord({
      originalTxHash: "0x" + "33".repeat(32),
      status: "submitting",
    })
    await store.create(record)

    const patched = await store.patch(record.originalTxHash, {
      status: "racing",
      terminalState: "mined-as-replacement",
      terminalAt: Date.now(),
    })
    expect(patched.status).toBe("racing")
    expect(patched.terminalState).toBe("mined-as-replacement")
    expect(patched.terminalAt).toBeDefined()

    const got = store.get(record.originalTxHash)
    expect(got!.status).toBe("racing")
    expect(got!.terminalState).toBe("mined-as-replacement")
  })

  it("patch throws if no record exists", async () => {
    const { store } = newStorage()
    await store.load()
    await expect(
      store.patch("0x" + "ff".repeat(32), { status: "racing" }),
    ).rejects.toThrow(/no record for/)
  })

  it("remove deletes the record", async () => {
    const { store } = newStorage()
    await store.load()
    const record = makeRaceRecord({ originalTxHash: "0x" + "44".repeat(32) })
    await store.create(record)
    await store.remove(record.originalTxHash)
    expect(store.get(record.originalTxHash)).toBeNull()
    expect(store.list().length).toBe(0)
  })

  it("clearAll empties every record", async () => {
    const { store } = newStorage()
    await store.load()
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "55".repeat(32) }))
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "66".repeat(32) }))
    await store.clearAll()
    expect(store.list().length).toBe(0)
  })
})

describe("TxRaceStorage — listeners", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  it("onListChanged fires on create / patch / remove", async () => {
    const { store } = newStorage()
    await store.load()
    const events: number[] = []
    const unsub = store.onListChanged((records) => events.push(records.length))

    const record = makeRaceRecord({ originalTxHash: "0x" + "77".repeat(32) })
    await store.create(record)
    await store.patch(record.originalTxHash, { status: "racing" })
    await store.remove(record.originalTxHash)

    expect(events.length).toBeGreaterThanOrEqual(3)
    // Last event should reflect the empty list after remove.
    expect(events[events.length - 1]).toBe(0)
    unsub()
  })

  it("unsubscribing onListChanged stops notifications", async () => {
    const { store } = newStorage()
    await store.load()
    let count = 0
    const unsub = store.onListChanged(() => count++)
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "88".repeat(32) }))
    const beforeUnsub = count
    unsub()
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "99".repeat(32) }))
    expect(count).toBe(beforeUnsub)
  })

  it("listener errors are swallowed", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { store } = newStorage()
    await store.load()
    store.onListChanged(() => {
      throw new Error("listener boom")
    })
    let secondaryFired = false
    store.onListChanged(() => {
      secondaryFired = true
    })
    await store.create(makeRaceRecord({ originalTxHash: "0x" + "aa".repeat(32) }))
    expect(secondaryFired).toBe(true)
    warnSpy.mockRestore()
  })

  it("onUpdated fires for create / patch", async () => {
    const { store } = newStorage()
    await store.load()
    const seen: TxRaceRecord[] = []
    const unsub = store.onUpdated((record) => seen.push(record))
    const record = makeRaceRecord({ originalTxHash: "0x" + "bb".repeat(32) })
    await store.create(record)
    await store.patch(record.originalTxHash, { status: "racing" })
    expect(seen.length).toBe(2)
    expect(seen[0]!.originalTxHash).toBe(record.originalTxHash)
    unsub()
  })
})

describe("TxRaceStorage — persistence", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  it("write a record, reset the singleton, re-create from same encrypted adapter, load → record returns", async () => {
    const inner = new InMemoryStorageAdapter()
    const provider = xorProvider("0011223344556677")

    const a = TxRaceStorage.get(new EncryptedStorageAdapter(inner, provider))
    await a.load()
    const record = makeRaceRecord({ originalTxHash: "0x" + "cc".repeat(32) })
    await a.create(record)

    // Reset the singleton — keep the same inner storage so the ciphertext
    // blob persists.
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
    const b = TxRaceStorage.get(
      new EncryptedStorageAdapter(inner, xorProvider("0011223344556677")),
    )
    await b.load()

    const got = b.get(record.originalTxHash)
    expect(got).not.toBeNull()
    expect(got!.originalTxHash).toBe(record.originalTxHash)
    expect(got!.kind).toBe(record.kind)
    expect(got!.replacementTxHash).toBe(record.replacementTxHash)
  })
})

describe("TxRaceStorage — reorg reopen", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  const HASH = "0x" + "44".repeat(32)

  const terminalRecord = (terminalState: TxRaceRecord["terminalState"]) =>
    makeRaceRecord({
      originalTxHash: HASH,
      status: "racing",
      terminalState,
      terminalAt: 1234,
    })

  it("reopens a mined-as-* terminal back to racing with epoch bump and cleared terminal fields", async () => {
    const { store } = newStorage()
    await store.load()
    await store.create(terminalRecord("mined-as-original"))

    const reopened = await store.reopen(HASH)

    expect(reopened?.status).toBe("racing")
    expect(reopened?.terminalState).toBeUndefined()
    expect(reopened?.terminalAt).toBeUndefined()
    expect(reopened?.reorgEpoch).toBe(1)
  })

  it("refuses to reopen non-mined terminals and non-terminal records", async () => {
    const { store } = newStorage()
    await store.load()
    await store.create(terminalRecord("both-failed"))
    expect((await store.reopen(HASH))?.terminalState).toBe("both-failed")

    const other = "0x" + "55".repeat(32)
    await store.create(makeRaceRecord({ originalTxHash: other, status: "racing" }))
    expect((await store.reopen(other))?.reorgEpoch).toBeUndefined()
  })

  it("returns null for an unknown hash", async () => {
    const { store } = newStorage()
    await store.load()
    expect(await store.reopen(HASH)).toBeNull()
  })

  it("stale terminal patch (no epoch) after reopen is a no-op; matching epoch goes through", async () => {
    const { store } = newStorage()
    await store.load()
    await store.create(terminalRecord("mined-as-replacement"))
    await store.reopen(HASH) // epoch 1

    const blocked = await store.patch(HASH, { terminalState: "mined-as-replacement" })
    expect(blocked.terminalState).toBeUndefined()

    const allowed = await store.patch(HASH, {
      terminalState: "mined-as-replacement",
      reorgEpoch: 1,
    })
    expect(allowed.terminalState).toBe("mined-as-replacement")
  })
})

describe("TxRaceStorage — encryption", () => {
  beforeEach(() => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
  })

  it("the underlying IStorageAdapter sees ciphertext only — no plaintext originalTxHash visible", async () => {
    resetSingleton(TxRaceStorage as unknown as { instance: TxRaceStorage | null })
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(
      inner,
      xorProvider("00112233445566778899aabbccddeeff"),
    )
    const store = TxRaceStorage.get(adapter)
    await store.load()

    const originalHash = "0x" + "cafe".repeat(16)
    const replacementHash = "0x" + "beef".repeat(16)
    const record = makeRaceRecord({
      originalTxHash: originalHash,
      replacementTxHash: replacementHash,
    })
    await store.create(record)

    // Probe the underlying inner storage directly — must NOT contain plaintext.
    // The RecordStorage uses a single key. We don't know the key here, but we
    // can scan all keys.
    const probe = async (key: string) => await inner.getItem(key)

    // The TxRaceStorage uses KEY_TX_RACE = "@obsidion/tx-race/records".
    const stored = await probe("@obsidion/tx-race/records")
    expect(stored).not.toBeNull()
    // Plaintext sentinel pieces of the original tx hash must not appear.
    expect(stored).not.toContain(originalHash)
    expect(stored).not.toContain(originalHash.slice(2))
    expect(stored).not.toContain(replacementHash)
    expect(stored).not.toContain("cancel")
    expect(stored).not.toContain("submitting")
  })
})
