/**
 * Unit tests for `TestAlphaAuthService` covering the MasterKeyVault
 * round-trip, K256/MSK isolation, getDerivedKey output equality with
 * poseidon2HashWithSeparator, and partial-state recovery.
 *
 * Pattern reference: MobileAlphaAuthService.cache.test.ts — mocks
 * poseidon2 + Fr because bb.js / Barretenberg sync is unreliable under
 * jsdom/vitest. The mocked derivation is deterministic so the test
 * still asserts the correct (msk, separator) tuple flows in.
 *
 * EcdsaK256 also depends on bb.js, so the K256 surface is mocked too —
 * createPasskey's "did K256 land in storage" claim is the load-bearing
 * assertion, not the actual ECDSA pubkey.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

// Do NOT mock @aztec/aztec.js/fields — Fr is used transitively across the
// SDK and front-core (FunctionSelector.fromField, etc). Only the poseidon
// hashing path is unreliable under jsdom; mocking that alone is enough.
vi.mock("@aztec/foundation/crypto/poseidon", () => ({
  poseidon2HashWithSeparator: vi.fn(
    async (input: Array<{ toBuffer: () => Buffer }>, sep: number) => {
      // Deterministic fake derivation: first byte = (separator & 0xff),
      // rest = first input's bytes XOR (sep & 0xff). Lets the test detect
      // both domain-separator wiring and MSK input plumbing.
      const inBuf = input[0].toBuffer()
      const out = new Uint8Array(32)
      out[0] = sep & 0xff
      for (let i = 1; i < 32; i++) out[i] = inBuf[i] ^ (sep & 0xff)
      return { toBuffer: () => Buffer.from(out) }
    },
  ),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => {
  // Partial mock: keep all SDK exports the rest of front-core relies on
  // (TokenActionEnum, AUTH_TYPE, etc.) but stub the K256 ECDSA provider
  // because bb.js secp256k1 native bindings don't init under jsdom.
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    EcdsaK256AlphaAuthProvider: class {
      constructor(public readonly privateKey: Buffer) {}
      async getPubkeys(): Promise<[Buffer, Buffer]> {
        // 32-byte halves so concat → 64 bytes / 128 hex chars.
        return [Buffer.alloc(32, 0xaa), Buffer.alloc(32, 0xbb)]
      }
    },
  }
})

import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { TestAlphaAuthService, type MasterKeyVault } from "../../src/core/services/index"
import { DOMAIN_SEPARATORS } from "../../src/core/storages/index"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

class InMemoryVault implements MasterKeyVault {
  private value: string | undefined

  async load(): Promise<string | undefined> {
    return this.value
  }

  async store(hex: string): Promise<void> {
    this.value = hex
  }

  raw(): string | undefined {
    return this.value
  }
}

const TEST_K256_KEY = "test_k256_private_key"
// Field-modulus-safe test MSK: leading zero byte keeps it well under bn254's
// field modulus while still exercising 32-byte hex parsing.
const MSK_HEX = "0x00" + "ab".repeat(31)

function freshService(): {
  service: TestAlphaAuthService
  storage: InMemoryStorageAdapter
  vault: InMemoryVault
} {
  resetSingleton(
    TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
  )
  const storage = new InMemoryStorageAdapter()
  const vault = new InMemoryVault()
  const service = new TestAlphaAuthService(storage, vault)
  return { service, storage, vault }
}

describe("TestAlphaAuthService — MasterKeyVault wiring", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
  })

  it("createPasskey writes K256 but defers the MSK to commitSecret; no cross-contamination", async () => {
    const { service, storage, vault } = freshService()
    const created = await service.createPasskey("Alice")

    const k256 = await storage.getItem(TEST_K256_KEY)
    expect(k256).not.toBeNull()
    expect(k256).toMatch(/^[0-9a-f]{64}$/)

    // createPasskey mints + returns the MSK but does NOT vault it — commitSecret
    // is the only persistence point (mirrors MobileAlphaAuthService).
    expect(vault.raw()).toBeUndefined()

    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    expect(vault.raw()).toBe(created.secretKey.toString())
    // MSK is NOT in the K256 storage slot.
    expect(await storage.getItem("test_master_secret_key")).toBeNull()
  })

  it("createPasskey reuses an existing vault MSK (rotation parity)", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    const created = await service.createPasskey("Alice")

    expect(created.secretKey.toString()).toBe(MSK_HEX)
    expect(vault.raw()).toBe(MSK_HEX)
  })

  it("getSecretKey returns the MSK that was stored via the vault", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    const fr = await service.getSecretKey()
    expect(fr).toBeDefined()
    expect(fr!.toString()).toBe(MSK_HEX)
  })

  it("getSecretKey returns undefined when the vault has no value", async () => {
    const { service } = freshService()
    expect(await service.getSecretKey()).toBeUndefined()
  })

  // Make the test-mode upgrade error deterministic on the boot path.
  // `useAccount.getAccountContract` calls `getSecretKey` directly, so a
  // tester upgrading from a Keychain-backed test build (K256 already in
  // AsyncStorage but vault.load() returning undefined) must hit the same
  // pinned `TestAccountStateMismatch` string `recoverPasskey` produces —
  // not a generic "secretKey missing" error. The string is verified
  // character-identically against `recoverPasskey`'s line 220-222 throw
  // so any UI / log handler routing on it keeps working.
  it("getSecretKey throws TestAccountStateMismatch when K256 is in storage but the vault is empty (boot-path)", async () => {
    const { service, storage } = freshService()
    await storage.setItem(TEST_K256_KEY, "deadbeef".repeat(8))
    await expect(service.getSecretKey()).rejects.toThrow(
      "TestAccountStateMismatch: K256 present but MSK missing — Reset App and re-onboard",
    )
  })

  it("getSecretKey returns undefined when BOTH K256 and the vault are empty (fresh install)", async () => {
    // The partial-state branch must NOT fire for a clean pre-onboarding
    // install — that's the call that returns `undefined` and lets the UI
    // route to the create-account flow.
    const { service } = freshService()
    expect(await service.getSecretKey()).toBeUndefined()
  })

  it("getSecretKey concurrent partial-state calls collapse to one storage read pair via in-flight de-dup", async () => {
    // Two parallel callers in the partial-state condition must collapse
    // to one vault.load() + one storage.getItem(K256) and one thrown
    // error — the same in-flight discipline that protects against
    // duplicate biometric prompts in the working-state path. Without
    // this, a parallel boot could double-throw and leak the in-flight
    // slot.
    const { service, storage, vault } = freshService()
    await storage.setItem(TEST_K256_KEY, "deadbeef".repeat(8))
    const loadSpy = vi.spyOn(vault, "load")
    const k256Spy = vi.spyOn(storage, "getItem")

    const [a, b] = await Promise.allSettled([
      service.getSecretKey(),
      service.getSecretKey(),
    ])
    expect(a.status).toBe("rejected")
    expect(b.status).toBe("rejected")
    expect((a as PromiseRejectedResult).reason.message).toContain(
      "TestAccountStateMismatch",
    )
    expect((b as PromiseRejectedResult).reason.message).toContain(
      "TestAccountStateMismatch",
    )
    expect(loadSpy).toHaveBeenCalledTimes(1)
    // K256 read fires only when vault.load() returns undefined — once
    // for both callers because they share the in-flight promise.
    expect(k256Spy).toHaveBeenCalledWith(TEST_K256_KEY)
    expect(k256Spy).toHaveBeenCalledTimes(1)
  })

  it("two instances backed by the same storage + vault see the same K256 + MSK (F3)", async () => {
    // Plan-promised: "K256 key persists across two TestAlphaAuthService
    // instances backed by the same IStorageAdapter + MasterKeyVault"
    // (proves storage layering is correct after the refactor).
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    const storage = new InMemoryStorageAdapter()
    const vault = new InMemoryVault()

    const a = new TestAlphaAuthService(storage, vault)
    const created = await a.createPasskey("Alice")
    // commitSecret is the persistence point (mirrors the onboarding flow).
    await a.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })

    const b = new TestAlphaAuthService(storage, vault)
    expect((await b.getSecretKey())!.toString()).toBe(created.secretKey.toString())
    const recovered = await b.recoverPasskey()
    // New contract: recover returns candidates + a "test" source (single minted
    // candidate, committed without an address check by the orchestrator).
    expect(recovered.candidateSource).toBe("test")
    expect(recovered.candidates.first!.toString()).toBe(created.secretKey.toString())
    expect(recovered.credentialId).toBe("test-ecdsa-k256")
  })
})

describe("TestAlphaAuthService.getDerivedKey", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("derives a 32-byte Uint8Array using the 'pending-store' separator and the loaded MSK", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    const derived = await service.getDerivedKey("pending-store")
    expect(derived).toBeInstanceOf(Uint8Array)
    expect(derived.length).toBe(32)

    // Poseidon was called once with [Fr(MSK)] and the "pending-store" selector.
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(1)
    const [inputs, sep] = vi.mocked(poseidon2HashWithSeparator).mock.calls[0]!
    expect(sep).toBe(DOMAIN_SEPARATORS["pending-store"])
    expect(inputs).toHaveLength(1)
    expect((inputs[0] as Fr).toString()).toBe(MSK_HEX)

    // Full-buffer equality against the mocked poseidon output (F3 fix —
    // was previously checking only byte 0).
    const expected = await vi
      .mocked(poseidon2HashWithSeparator)
      .mock.results[0]!.value as { toBuffer: () => Buffer }
    expect(Buffer.from(derived).equals(expected.toBuffer())).toBe(true)
  })

  it("rejects with 'Master secret not available' when no MSK is in the vault", async () => {
    const { service } = freshService()
    await expect(service.getDerivedKey("pending-store")).rejects.toThrow(
      "Master secret not available; cannot derive key",
    )
    expect(poseidon2HashWithSeparator).not.toHaveBeenCalled()
  })

  it("rejects with 'Unknown derived-key domain' for an unknown domain and does NOT touch the vault", async () => {
    const { service, vault } = freshService()
    const loadSpy = vi.spyOn(vault, "load")
    await expect(service.getDerivedKey("not-a-real-domain")).rejects.toThrow(
      "Unknown derived-key domain: not-a-real-domain",
    )
    expect(loadSpy).not.toHaveBeenCalled()
    expect(poseidon2HashWithSeparator).not.toHaveBeenCalled()
  })
})

describe("TestAlphaAuthService — MSK + derived-key cache (FaceID prompt suppression)", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  // Regression for the device test-mode FaceID-on-every-call bug:
  // every persistPendingRecord / encrypted-storage write triggered a
  // SecItemCopyMatching round-trip because TestAlphaAuthService had no
  // session cache. MobileAlphaAuthService caches the MSK + per-domain
  // derived keys for CACHE_TTL_MS; this service must too.
  it("getSecretKey hits the vault once across many calls within the cache TTL", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")

    const first = await service.getSecretKey()
    const second = await service.getSecretKey()
    const third = await service.getSecretKey()

    expect(first!.toString()).toBe(MSK_HEX)
    expect(second!.toString()).toBe(MSK_HEX)
    expect(third!.toString()).toBe(MSK_HEX)
    expect(loadSpy).toHaveBeenCalledTimes(1)
  })

  it("getDerivedKey hits the vault once and poseidon once per domain across many calls", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")

    const a = await service.getDerivedKey("pending-store")
    const b = await service.getDerivedKey("pending-store")
    const c = await service.getDerivedKey("pending-store")

    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    expect(Buffer.from(a).equals(Buffer.from(c))).toBe(true)
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(1)
  })

  it("getSecretKey + getDerivedKey share the cache: only one vault load total", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")

    await service.getSecretKey()
    await service.getDerivedKey("pending-store")
    await service.getSecretKey()
    await service.getDerivedKey("pending-store")

    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(1)
  })

  it("clear() flushes the MSK + derived-key caches so the next call reloads from the vault", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")

    await service.getSecretKey()
    await service.getDerivedKey("pending-store")
    expect(loadSpy).toHaveBeenCalledTimes(1)

    service.clear()

    await service.getSecretKey()
    await service.getDerivedKey("pending-store")
    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(2)
  })
})

describe("TestAlphaAuthService — in-flight de-duplication (FaceID prompt collapse)", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("two parallel getSecretKey calls share one vault.load round-trip", async () => {
    // Deferred resolution: the in-flight promise must be installed before
    // the second caller arrives, otherwise both would issue independent
    // vault.load() reads — and on device, two FaceID prompts.
    const { service, vault } = freshService()
    let resolveLoad: (v: string) => void
    const loadSpy = vi
      .spyOn(vault, "load")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveLoad = resolve
          }),
      )

    const p1 = service.getSecretKey()
    const p2 = service.getSecretKey()
    const p3 = service.getSecretKey()

    // The in-flight body is deferred to a microtask (Promise.resolve().then)
    // so synchronous throws can't escape the slot install. Flush microtasks
    // to let the body reach its first await.
    await Promise.resolve()
    expect(loadSpy).toHaveBeenCalledTimes(1)

    resolveLoad!(MSK_HEX)
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1!.toString()).toBe(MSK_HEX)
    expect(r2!.toString()).toBe(MSK_HEX)
    expect(r3!.toString()).toBe(MSK_HEX)
    expect(loadSpy).toHaveBeenCalledTimes(1)
  })

  it("two parallel getDerivedKey calls share one poseidon round-trip", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    let resolveDerive: (v: { toBuffer: () => Buffer }) => void
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(
      () =>
        new Promise<{ toBuffer: () => Buffer }>((resolve) => {
          resolveDerive = resolve
        }),
    )

    // Warm the MSK cache first so dedup is asserted at the derived-key
    // layer specifically.
    await service.getSecretKey()

    const p1 = service.getDerivedKey("pending-store")
    const p2 = service.getDerivedKey("pending-store")
    const p3 = service.getDerivedKey("pending-store")

    await new Promise((r) => setTimeout(r, 0))
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(1)

    const out = new Uint8Array(32)
    out[0] = DOMAIN_SEPARATORS["pending-store"]! & 0xff
    resolveDerive!({ toBuffer: () => Buffer.from(out) })

    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1).toBe(r2)
    expect(r1).toBe(r3)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(1)
  })
})

describe("TestAlphaAuthService — clear() during in-flight work", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("clear() racing an in-flight MSK load does NOT resurrect cachedMSK", async () => {
    // Codex MUST-FIX regression: previously the IIFE wrote cachedMSK
    // unconditionally after the await, so a clear() between in-flight
    // install and load resolution was undone by the post-await write.
    const { service, vault } = freshService()
    let resolveLoad: (v: string) => void
    const loadSpy = vi.spyOn(vault, "load").mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve
        }),
    )

    const inFlight = service.getSecretKey()
    await Promise.resolve()
    service.clear()
    resolveLoad!(MSK_HEX)
    const fr = await inFlight
    expect(fr).toBeDefined()

    // Cache must be empty — next call issues another vault.load.
    loadSpy.mockResolvedValueOnce(MSK_HEX)
    await service.getSecretKey()
    expect(loadSpy).toHaveBeenCalledTimes(2)
  })

  it("clear() racing an in-flight derivation does NOT resurrect cachedDerivedKeys", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")

    let resolveDerive: (v: { toBuffer: () => Buffer }) => void
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(
      () =>
        new Promise<{ toBuffer: () => Buffer }>((resolve) => {
          resolveDerive = resolve
        }) as unknown as ReturnType<typeof poseidon2HashWithSeparator>,
    )

    await service.getSecretKey()
    const inFlight = service.getDerivedKey("pending-store")
    await new Promise((r) => setTimeout(r, 0))
    service.clear()
    const out = new Uint8Array(32)
    out[0] = DOMAIN_SEPARATORS["pending-store"]! & 0xff
    resolveDerive!({ toBuffer: () => Buffer.from(out) })
    await inFlight

    await service.getDerivedKey("pending-store")
    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(2)
  })

  it("getSecretKey returns a fresh Fr on each call (defensive copy)", async () => {
    // Codex SHOULD-FIX regression: previously cached Fr directly. Upstream
    // Fr.value is publicly mutable and toBuffer() returns the backing array;
    // mutating one caller's Fr could poison every future cache hit.
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    const a = await service.getSecretKey()
    const b = await service.getSecretKey()
    expect(a).not.toBe(b)
    expect(a!.toString()).toBe(b!.toString())
  })
})

describe("TestAlphaAuthService — pre-slot clear() race", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("clear() racing getDerivedKey BEFORE the body installs its slot does NOT resurrect cache", async () => {
    // Even after slot-install-sync, the deferred body
    // calling `await this.getSecretKey()` post-clear would install a
    // fresh MSK slot, load from the vault, and re-cache cachedMSK
    // (resurrecting MSK state after logout even though the derived
    // cache itself bailed). Fix: identity-check the slot BEFORE calling
    // getSecretKey so a stale body bails before triggering the inner
    // load.
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)
    const loadSpy = vi.spyOn(vault, "load")
    await service.getSecretKey()
    expect(loadSpy).toHaveBeenCalledTimes(1)

    const inFlight = service.getDerivedKey("pending-store")
    service.clear()
    await inFlight.catch(() => undefined)

    // Without the early identity-check, the stale body would call into
    // getSecretKey post-clear and trigger another vault.load. With the
    // fix the body bails before that.
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(poseidon2HashWithSeparator).toHaveBeenCalledTimes(0)

    // Direct call after clear must re-load — cache really is empty.
    await service.getSecretKey()
    expect(loadSpy).toHaveBeenCalledTimes(2)
  })
})

describe("TestAlphaAuthService.recoverPasskey — partial-state recovery", () => {
  beforeEach(() => {
    resetSingleton(
      TestAlphaAuthService as unknown as { instance: TestAlphaAuthService | null },
    )
  })

  it("rejects with the pinned TestAccountStateMismatch message when K256 is present but vault MSK is missing", async () => {
    const { service, storage } = freshService()
    // Seed K256 only — simulate a tester upgrading without wiping AsyncStorage.
    await storage.setItem(TEST_K256_KEY, "ab".repeat(32))

    await expect(service.recoverPasskey()).rejects.toThrow(
      "TestAccountStateMismatch: K256 present but MSK missing — Reset App and re-onboard",
    )
  })

  it("F1: K256-present/MSK-missing mismatch leaves NO cached AlphaAuthProvider", async () => {
    // Codex Stage 4 MUST-FIX: a previous-impl bug called getAuthProvider()
    // before the mismatch check, which cached an EcdsaK256AlphaAuthProvider
    // even though account state was invalid. After the fix, recoverPasskey()
    // reads raw storage/vault BEFORE constructing any provider, so a
    // subsequent getAuthProvider() must return undefined too (not the
    // stale K256-only signer).
    const { service, storage } = freshService()
    await storage.setItem(TEST_K256_KEY, "ab".repeat(32))

    await expect(service.recoverPasskey()).rejects.toThrow("TestAccountStateMismatch")
    // Note: getAuthProvider() will still see K256 in storage and lazily
    // construct a provider — but that's a separate code path. The
    // invariant we're pinning is "recoverPasskey did not LEAK a cached
    // provider as a side effect of its mismatch check."
    // We assert that by reading the private cache via reflection.
    const cached = (service as unknown as { cachedProvider: unknown }).cachedProvider
    expect(cached).toBeUndefined()
  })

  it("F1: MSK-only / K256-missing mismatch also leaves NO cached AlphaAuthProvider", async () => {
    const { service, vault } = freshService()
    await vault.store(MSK_HEX)

    await expect(service.recoverPasskey()).rejects.toThrow("No test account found in storage")
    const cached = (service as unknown as { cachedProvider: unknown }).cachedProvider
    expect(cached).toBeUndefined()
  })

  it("rejects with the generic 'No test account found' message when both K256 and MSK are missing", async () => {
    const { service } = freshService()
    await expect(service.recoverPasskey()).rejects.toThrow("No test account found in storage")
  })

  it("succeeds end-to-end after createPasskey", async () => {
    const { service } = freshService()
    const created = await service.createPasskey("Alice")
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })

    const recovered = await service.recoverPasskey()
    expect(recovered.candidates.first!.toString()).toBe(created.secretKey.toString())
    expect(recovered.credentialId).toBe("test-ecdsa-k256")
    expect(recovered.pubkey).toMatch(/^[0-9a-f]{128}$/)
  })
})
