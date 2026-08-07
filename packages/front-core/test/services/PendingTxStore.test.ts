import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { Capsule, ExecutionPayload, HashedValues } from "@aztec/stdlib/tx"
import type { PendingTxRecord } from "@obsidion/sdk"

import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"
import { EncryptedStorageAdapter } from "../../src/core/storages/EncryptedStorageAdapter"
import type { CryptoProvider } from "../../src/core/storages/CryptoProvider"
import {
  CLOCK_SKEW_MARGIN_MS,
  KEY_PENDING,
  MAX_TX_LIFETIME_MS,
  PendingTxStore,
} from "../../src/core/services/pending-tx"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Identity-cipher CryptoProvider — preserves plaintext on the wire so tests
 * can assert ciphertext shape without re-implementing AEAD. To verify "no
 * plaintext leaks" properties we use a separate masking provider.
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
 * IStorageAdapter sees ciphertext, not plaintext. Decrypt errors produce a
 * thrown error (not silent corruption).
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
  function fnv32(bytes: Uint8Array): number {
    let h = 0x811c9dc5
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i]
      h = Math.imul(h, 0x01000193)
    }
    return h >>> 0
  }
  return {
    async encrypt(plaintext) {
      const pt = new TextEncoder().encode(plaintext)
      const ct = transform(pt)
      let hex = ""
      for (const b of ct) hex += b.toString(16).padStart(2, "0")
      return `${hex}:${fnv32(pt).toString(16)}`
    },
    async decrypt(ciphertext) {
      const [hex, tag] = ciphertext.split(":")
      if (!hex || !tag) throw new Error("malformed envelope")
      const ct = new Uint8Array(hex.length / 2)
      for (let i = 0; i < ct.length; i++) {
        ct[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16)
      }
      const pt = transform(ct)
      const expected = fnv32(pt).toString(16)
      if (expected !== tag) throw new Error("authentication failure")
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

function gasSettingsFixture(): GasSettings {
  return new GasSettings(
    new Gas(1_000, 2_000),
    new Gas(100, 200),
    new GasFees(10n, 20n),
    new GasFees(1n, 2n),
  )
}

/**
 * Construct a deterministic AztecAddress without invoking the curve-sqrt
 * subroutine that AztecAddress.random() relies on (bb.js / Barretenberg
 * sync), which is unreliable under jsdom.
 *
 * We synthesize a value bigger than 0 from a fixed-length hex string. The
 * "is a valid Aztec address" semantics aren't load-bearing here — the
 * persistence layer treats AztecAddress as opaque round-tripped data.
 */
function makeAddress(seed: string): AztecAddress {
  // Pad/truncate seed to 64 hex chars; left-pad with zero so high bits are
  // zero (avoids running afoul of the field modulus).
  const stripped = seed.startsWith("0x") ? seed.slice(2) : seed
  const padded = stripped.padStart(64, "0").slice(-64)
  return AztecAddress.fromStringUnsafe("0x" + padded)
}

let nextHashSeed = 1
function nextTxHash(): string {
  return "0x" + (nextHashSeed++).toString(16).padStart(64, "0")
}

async function makeRecord(overrides: Partial<PendingTxRecord> = {}): Promise<PendingTxRecord> {
  const now = overrides.submittedAt ?? Date.now()
  const expires = overrides.expiresAtMs ?? now + 60_000
  const txHash = overrides.txHash ?? nextTxHash()
  return {
    txHash,
    txNonce: overrides.txNonce ?? new Fr(0x1234n),
    from: overrides.from ?? makeAddress("aabbccdd"),
    executionPayload:
      overrides.executionPayload ?? new ExecutionPayload([], [], [], [], undefined),
    feeOptions: overrides.feeOptions ?? {
      gasSettings: gasSettingsFixture(),
    },
    expiresAtMs: expires,
    submittedAt: now,
    kind: overrides.kind ?? "send",
    ...overrides,
  }
}

async function newStore(): Promise<{
  store: PendingTxStore
  inner: InMemoryStorageAdapter
  adapter: EncryptedStorageAdapter
}> {
  resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
  const inner = new InMemoryStorageAdapter()
  const adapter = new EncryptedStorageAdapter(inner, passThroughProvider())
  const store = PendingTxStore.get(adapter)
  await store.load()
  return { store, inner, adapter }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PendingTxStore — construction and brand check", () => {
  beforeEach(() => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
  })

  it("rejects a plain (unwrapped) IStorageAdapter", () => {
    const inner = new InMemoryStorageAdapter()
    expect(() => PendingTxStore.get(inner)).toThrow(/EncryptedStorageAdapter/)
  })

  it("accepts an EncryptedStorageAdapter and returns the same instance on subsequent calls", () => {
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, passThroughProvider())
    const a = PendingTxStore.get(adapter)
    const b = PendingTxStore.get()
    expect(a).toBe(b)
  })
})

describe("PendingTxStore — happy path round-trip", () => {
  beforeEach(() => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
  })

  it("create → get round-trips a record", async () => {
    const { store } = await newStore()
    const record = await makeRecord()
    await store.create(record)

    const got = await store.get(record.txHash)
    expect(got).toBeDefined()
    expect(got!.txHash).toBe(record.txHash)
    expect(got!.kind).toBe("send")
    expect(got!.txNonce.toString()).toBe(record.txNonce.toString())
    expect(got!.from.toString()).toBe(record.from.toString())
  })

  it("create → list returns the record", async () => {
    const { store } = await newStore()
    const record = await makeRecord()
    await store.create(record)

    const list = await store.list()
    expect(list.length).toBe(1)
    expect(list[0]!.txHash).toBe(record.txHash)
  })

  it("patch updates fields in place; get returns the updated record", async () => {
    const { store } = await newStore()
    const record = await makeRecord()
    await store.create(record)

    const patched = await store.patch(record.txHash, {
      paylinkCiphertext: "deadbeef",
      kind: "send",
    })
    expect(patched).toBe(true)

    const got = await store.get(record.txHash)
    expect(got!.paylinkCiphertext).toBe("deadbeef")
  })

  it("patch on a non-existent record returns false", async () => {
    const { store } = await newStore()
    const ok = await store.patch("0x" + "00".repeat(32), { kind: "send" })
    expect(ok).toBe(false)
  })

  it("remove deletes the record; subsequent get returns undefined", async () => {
    const { store } = await newStore()
    const record = await makeRecord()
    await store.create(record)
    await store.remove(record.txHash)
    expect(await store.get(record.txHash)).toBeUndefined()
    expect((await store.list()).length).toBe(0)
  })

  it("clearAll empties every record", async () => {
    const { store } = await newStore()
    await store.create(await makeRecord({ txHash: "0x" + "aa".repeat(32) }))
    await store.create(await makeRecord({ txHash: "0x" + "bb".repeat(32) }))
    await store.clearAll()
    expect((await store.list()).length).toBe(0)
  })

  it("preserves a non-empty ExecutionPayload across round-trip", async () => {
    const { store } = await newStore()
    const feePayer = makeAddress("ffeeddccbbaa")
    // Test a payload that is empty in arrays but non-empty in feePayer — full
    // calls/auth/capsules/extra construction is covered by the SDK's
    // execution-payload.test.ts; here we want to verify the encoding boundary.
    const payload = new ExecutionPayload([], [], [], [], feePayer)
    const record = await makeRecord({ executionPayload: payload })
    await store.create(record)

    const got = await store.get(record.txHash)
    expect(got!.executionPayload.feePayer).toBeDefined()
    expect(got!.executionPayload.feePayer!.toString()).toBe(feePayer.toString())
  })

  // Regression for the test-mode async-send pipeline error
  // `c.toJSON is not a function`. `FunctionCall` and `HashedValues` define
  // a parsing schema but no instance `toJSON()`. The encoder used to call
  // `.toJSON()` directly on every entry, which threw the moment a real
  // payload reached the encrypted PendingTxStore (it was previously masked
  // by the in-memory store in test mode). Build a payload with REAL
  // upstream instances of every populated field and verify the full encode
  // → decrypt → decode round-trip rebuilds the runtime classes.
  it("round-trips an ExecutionPayload built from real upstream classes", async () => {
    const { store } = await newStore()
    const recipient = makeAddress("11223344")
    const call = FunctionCall.from({
      name: "transfer",
      to: recipient,
      selector: FunctionSelector.fromField(new Fr(0xdeadbeefn)),
      type: FunctionType.PRIVATE,
      hideMsgSender: true,
      isStatic: true,
      args: [new Fr(0x1n), new Fr(0x2n)],
      returnTypes: [{ kind: "field" }],
    })
    const witness = new AuthWitness(new Fr(0xaaaaaaaan), [new Fr(0x11n), new Fr(0x22n)])
    const capsuleContract = makeAddress("22334455")
    const capsuleScope = makeAddress("88990077")
    const capsule = new Capsule(
      capsuleContract,
      new Fr(0xc0ffeen),
      [new Fr(0x33n), new Fr(0x77n)],
      capsuleScope,
    )
    // Construct directly (don't call `fromArgs` — it invokes poseidon2 which
    // is unreliable under jsdom without bb.js wasm initialized).
    const hashed = new HashedValues([new Fr(0x44n), new Fr(0x55n)], new Fr(0x66n))
    const feePayer = makeAddress("ffeeddccbbaa")
    const payload = new ExecutionPayload(
      [call],
      [witness],
      [capsule],
      [hashed],
      feePayer,
    )
    const record = await makeRecord({ executionPayload: payload })

    await store.create(record)
    const got = await store.get(record.txHash)
    expect(got).toBeDefined()

    // FunctionCall — every constructor field must round-trip.
    expect(got!.executionPayload.calls.length).toBe(1)
    const gotCall = got!.executionPayload.calls[0]!
    expect(gotCall.name).toBe("transfer")
    expect(gotCall.to.toString()).toBe(recipient.toString())
    expect(gotCall.selector.toString()).toBe(call.selector.toString())
    expect(gotCall.type).toBe(FunctionType.PRIVATE)
    expect(gotCall.hideMsgSender).toBe(true)
    expect(gotCall.isStatic).toBe(true)
    expect(gotCall.args.map((a) => a.toString())).toEqual(
      call.args.map((a) => a.toString()),
    )
    expect(gotCall.returnTypes).toEqual(call.returnTypes)

    // AuthWitness — both requestHash and witness vector must round-trip.
    expect(got!.executionPayload.authWitnesses.length).toBe(1)
    const gotWitness = got!.executionPayload.authWitnesses[0]!
    expect(gotWitness.requestHash.toString()).toBe(witness.requestHash.toString())
    expect(gotWitness.witness.map((f) => f.toString())).toEqual(
      witness.witness.map((f) => f.toString()),
    )

    // Capsule — every constructor field must round-trip, including the
    // optional `scope`.
    expect(got!.executionPayload.capsules.length).toBe(1)
    const gotCapsule = got!.executionPayload.capsules[0]!
    expect(gotCapsule.contractAddress.toString()).toBe(capsuleContract.toString())
    expect(gotCapsule.storageSlot.toString()).toBe(capsule.storageSlot.toString())
    expect(gotCapsule.data.map((f) => f.toString())).toEqual(
      capsule.data.map((f) => f.toString()),
    )
    expect(gotCapsule.scope?.toString()).toBe(capsuleScope.toString())

    // HashedValues — both `values` and `hash` must round-trip.
    expect(got!.executionPayload.extraHashedArgs.length).toBe(1)
    const gotHashed = got!.executionPayload.extraHashedArgs[0]!
    expect(gotHashed.hash.toString()).toBe(hashed.hash.toString())
    expect(gotHashed.values.map((f) => f.toString())).toEqual(
      hashed.values.map((f) => f.toString()),
    )

    // feePayer.
    expect(got!.executionPayload.feePayer!.toString()).toBe(feePayer.toString())
  })

  it("preserves accountFeePaymentMethodOptions across round-trip; drops walletFeePaymentMethod", async () => {
    const { store } = await newStore()
    const accountOpts = { kind: "sponsored", contractAddress: "0xdeadbeef" }
    const record = await makeRecord({
      feeOptions: {
        accountFeePaymentMethodOptions: accountOpts as never,
        gasSettings: gasSettingsFixture(),
        // Intentionally include a non-serializable runtime "method" — we
        // expect it to be stripped on encode.
        walletFeePaymentMethod: { _runtime: true } as never,
      },
    })
    await store.create(record)

    const got = await store.get(record.txHash)
    expect(got!.feeOptions.accountFeePaymentMethodOptions).toEqual(accountOpts)
    expect(got!.feeOptions.walletFeePaymentMethod).toBeUndefined()
  })

  // Regression for the test-mode cancel-during-MINING bug: the runtime
  // `walletFeePaymentMethod` is dropped on encode, so cancel/speed-up
  // recovers the fee call from the persisted `feeSetupCall` snapshot
  // instead. The snapshot is a `FunctionCall` and must round-trip
  // through the encrypted store as a runtime `FunctionCall` instance.
  it("preserves feeSetupCall across round-trip as a runtime FunctionCall", async () => {
    const { store } = await newStore()
    const target = makeAddress("aabbccdd")
    const fpcCall = FunctionCall.from({
      name: "fee_entrypoint_private",
      to: target,
      selector: FunctionSelector.fromField(new Fr(0xfeec0deen)),
      type: FunctionType.PRIVATE,
      hideMsgSender: false,
      isStatic: false,
      args: [new Fr(0x1234n), new Fr(0x5678n)],
      returnTypes: [],
    })
    const record = await makeRecord({ feeSetupCall: fpcCall })

    await store.create(record)
    const got = await store.get(record.txHash)
    expect(got).toBeDefined()
    expect(got!.feeSetupCall).toBeDefined()
    const gotCall = got!.feeSetupCall!
    expect(gotCall.name).toBe("fee_entrypoint_private")
    expect(gotCall.to.toString()).toBe(target.toString())
    expect(gotCall.selector.toString()).toBe(fpcCall.selector.toString())
    expect(gotCall.type).toBe(FunctionType.PRIVATE)
    expect(gotCall.args.map((a) => a.toString())).toEqual(
      fpcCall.args.map((a) => a.toString()),
    )
  })

  it("round-trips feeSetupCall: undefined as undefined (backward-compat)", async () => {
    const { store } = await newStore()
    const record = await makeRecord({ feeSetupCall: undefined })
    await store.create(record)
    const got = await store.get(record.txHash)
    expect(got!.feeSetupCall).toBeUndefined()
  })
})

describe("PendingTxStore — encryption", () => {
  beforeEach(() => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
  })

  it("the underlying IStorageAdapter sees ciphertext only — no plaintext recipient or amount", async () => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, xorProvider("00112233445566778899aabbccddeeff"))
    const store = PendingTxStore.get(adapter)
    await store.load()

    const recipient = makeAddress("11223344556677889900aabbccddeeff")
    const recipientHex = recipient.toString()
    const record = await makeRecord({ from: recipient })
    await store.create(record)

    const stored = await inner.getItem(KEY_PENDING)
    expect(stored).not.toBeNull()
    // Plaintext recipient must not appear anywhere in the stored blob.
    expect(stored).not.toContain(recipientHex)
    expect(stored).not.toContain(recipient.toString().slice(2))
  })

  it("tampered ciphertext makes getItem throw rather than return corrupted data", async () => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, xorProvider("0011223344556677"))
    // Round-trip: write a record then mutate the underlying ciphertext.
    const store = PendingTxStore.get(adapter)
    await store.load()
    await store.create(await makeRecord())
    const stored = (await inner.getItem(KEY_PENDING))!
    const tampered = stored[0] === "0" ? "1" + stored.slice(1) : "0" + stored.slice(1)
    await inner.setItem(KEY_PENDING, tampered)

    // Re-create a fresh store instance to force a fresh load.
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const nextStore = PendingTxStore.get(
      new EncryptedStorageAdapter(inner, xorProvider("0011223344556677")),
    )
    // The tampered envelope throws inside RecordStorage.load — caught and
    // logged as a warning. The list should be empty rather than corrupted.
    await nextStore.load()
    expect((await nextStore.list()).length).toBe(0)
  })

  it("rotated key (fresh install) drops old records on load rather than crashing", async () => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, xorProvider("0011223344556677"))
    const store = PendingTxStore.get(adapter)
    await store.load()
    await store.create(await makeRecord())

    // Simulate a fresh install: same inner storage, different key.
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const rotated = PendingTxStore.get(
      new EncryptedStorageAdapter(inner, xorProvider("ffffffffffffffff")),
    )
    await rotated.load()
    expect((await rotated.list()).length).toBe(0)
  })
})

describe("PendingTxStore — TTL passive eviction", () => {
  beforeEach(() => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-30T12:00:00.000Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("a record past TTL appears in listExpired() but NOT in list(); get() returns undefined", async () => {
    const { store } = await newStore()
    const now = Date.now()
    const record = await makeRecord({
      submittedAt: now,
      expiresAtMs: now + 1000,
      txHash: "0x" + "11".repeat(32),
    })
    await store.create(record)

    expect((await store.list()).length).toBe(1)
    expect((await store.listExpired()).length).toBe(0)

    // Jump past expiry + clock-skew margin.
    vi.setSystemTime(new Date(now + 1000 + CLOCK_SKEW_MARGIN_MS + 100))

    expect((await store.list()).length).toBe(0)
    expect((await store.listExpired()).length).toBe(1)
    expect(await store.get(record.txHash)).toBeUndefined()
  })

  it("the underlying blob is preserved across passive eviction (only removeExpired deletes it)", async () => {
    const { store, inner } = await newStore()
    const now = Date.now()
    const record = await makeRecord({
      submittedAt: now,
      expiresAtMs: now + 1000,
      txHash: "0x" + "22".repeat(32),
    })
    await store.create(record)

    vi.setSystemTime(new Date(now + 1000 + CLOCK_SKEW_MARGIN_MS + 100))
    expect((await store.list()).length).toBe(0)

    const blob = await inner.getItem(KEY_PENDING)
    expect(blob).not.toBeNull()
    expect(blob!.length).toBeGreaterThan(0)

    await store.removeExpired(record.txHash)
    expect((await store.listExpired()).length).toBe(0)
  })

  it("TTL ceiling enforces MAX_TX_LIFETIME (24h) even if expiresAtMs is later", async () => {
    const { store } = await newStore()
    const now = Date.now()
    const record = await makeRecord({
      submittedAt: now - 25 * 3600 * 1000,
      // expiresAtMs claims another 24h, but the ceiling ties at submittedAt + 24h.
      expiresAtMs: now + 1_000_000,
      txHash: "0x" + "33".repeat(32),
    })
    await store.create(record)

    expect((await store.list()).length).toBe(0)
    expect((await store.listExpired()).length).toBe(1)
  })

  it("a record submittedAt -23h with expiresAtMs at +24h is still live", async () => {
    const { store } = await newStore()
    const now = Date.now()
    const record = await makeRecord({
      submittedAt: now - 23 * 3600 * 1000,
      expiresAtMs: now + 3600 * 1000,
      txHash: "0x" + "44".repeat(32),
    })
    await store.create(record)

    expect((await store.list()).length).toBe(1)
    expect((await store.listExpired()).length).toBe(0)
  })

  it("TTL: per-tx expiry (5h ago, expires after 4h) is in listExpired even though under MAX_TX_LIFETIME", async () => {
    const { store } = await newStore()
    const now = Date.now()
    const record = await makeRecord({
      submittedAt: now - 5 * 3600 * 1000,
      expiresAtMs: now - 1 * 3600 * 1000, // i.e. submittedAt + 4h, already past
      txHash: "0x" + "55".repeat(32),
    })
    await store.create(record)

    expect((await store.list()).length).toBe(0)
    expect((await store.listExpired()).length).toBe(1)
  })

  it("TTL clock-skew margin: expiresAtMs = now - 10s is still live; -60s is expired", async () => {
    const { store } = await newStore()
    const now = Date.now()
    const live = await makeRecord({
      submittedAt: now - 60_000,
      expiresAtMs: now - 10_000,
      txHash: "0x" + "66".repeat(32),
    })
    const dead = await makeRecord({
      submittedAt: now - 120_000,
      expiresAtMs: now - 60_000,
      txHash: "0x" + "77".repeat(32),
    })
    await store.create(live)
    await store.create(dead)

    const liveList = await store.list()
    const expiredList = await store.listExpired()
    expect(liveList.map((r) => r.txHash)).toContain(live.txHash)
    expect(liveList.map((r) => r.txHash)).not.toContain(dead.txHash)
    expect(expiredList.map((r) => r.txHash)).toContain(dead.txHash)
    expect(expiredList.map((r) => r.txHash)).not.toContain(live.txHash)
  })

  it("removeExpired throws on a non-expired record (defense-in-depth)", async () => {
    const { store } = await newStore()
    const record = await makeRecord({ txHash: "0x" + "88".repeat(32) })
    await store.create(record)
    await expect(store.removeExpired(record.txHash)).rejects.toThrow(/not expired/)
  })
})

describe("PendingTxStore — concurrency and listeners", () => {
  beforeEach(() => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
  })

  it("two create calls for the same txHash → last-write-wins, single record", async () => {
    const { store } = await newStore()
    const txHash = "0x" + "99".repeat(32)
    await store.create(await makeRecord({ txHash, kind: "send" }))
    await store.create(await makeRecord({ txHash, kind: "send", paylinkCiphertext: "second" }))

    const list = await store.list()
    expect(list.length).toBe(1)
    expect(list[0]!.paylinkCiphertext).toBe("second")
  })

  it("onUpdated fires for create / patch / remove with the changed txHash", async () => {
    const { store } = await newStore()
    const events: string[] = []
    const unsub = store.onUpdated((h) => events.push(h))

    const record = await makeRecord({ txHash: "0x" + "aa".repeat(32) })
    await store.create(record)
    await store.patch(record.txHash, { paylinkCiphertext: "x" })
    await store.remove(record.txHash)

    expect(events.length).toBe(3)
    expect(events.every((e) => e === record.txHash)).toBe(true)
    unsub()
  })

  it("storage state survives clear-in-memory + recreate + load round-trip", async () => {
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, xorProvider("0011223344556677"))
    const a = PendingTxStore.get(adapter)
    await a.load()
    const record = await makeRecord({ txHash: "0x" + "bb".repeat(32) })
    await a.create(record)

    // Drop the in-memory singleton — keep the same inner storage so the
    // ciphertext blob persists. Re-create with the same key and load.
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    const b = PendingTxStore.get(
      new EncryptedStorageAdapter(inner, xorProvider("0011223344556677")),
    )
    await b.load()
    const got = await b.get(record.txHash)
    expect(got).toBeDefined()
    expect(got!.txHash).toBe(record.txHash)
  })
})

describe("PendingTxStore — interface conformance", () => {
  it("is type-assignable to IPendingTxStore", async () => {
    const inner = new InMemoryStorageAdapter()
    const adapter = new EncryptedStorageAdapter(inner, passThroughProvider())
    resetSingleton(PendingTxStore as unknown as { instance: PendingTxStore | null })
    // Compile-time assignability check. Runtime is a no-op.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _check: import("@obsidion/sdk").IPendingTxStore = PendingTxStore.get(adapter)
    expect(_check).toBeDefined()
  })
})

void MAX_TX_LIFETIME_MS // referenced for export coverage
