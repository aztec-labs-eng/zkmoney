import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// ---------------------------------------------------------------------------
// Module-level mocks. Hoisted by vi.mock above any import of the SUT, so the
// SUT's transitive imports resolve to these stubs.
// ---------------------------------------------------------------------------

vi.mock("@aztec/aztec.js/fields", () => {
  // Minimal Fr that round-trips through a 32-byte buffer; enough surface for
  // the cache to compare derivations and for getSecretKey to return a value.
  class Fr {
    constructor(public readonly bytes: Uint8Array) {}
    static fromString(hex: string): Fr {
      const stripped = hex.startsWith("0x") ? hex.slice(2) : hex
      const padded = stripped.padStart(64, "0")
      return new Fr(new Uint8Array(Buffer.from(padded, "hex")))
    }
    static fromBuffer(buf: Buffer | Uint8Array): Fr {
      return new Fr(new Uint8Array(buf))
    }
    toBuffer(): Buffer {
      return Buffer.from(this.bytes)
    }
  }
  return { Fr }
})

vi.mock("@aztec/foundation/crypto/poseidon", () => ({
  poseidon2HashWithSeparator: vi.fn(async (input: Array<{ toBuffer: () => Buffer }>, sep: number) => {
    // Deterministic fake derivation: first byte = (separator & 0xff), rest =
    // first input's bytes XOR (sep & 0xff). Lets the test detect both
    // domain-separator wiring and stale-cache leakage.
    const inBuf = input[0].toBuffer()
    const out = new Uint8Array(32)
    out[0] = sep & 0xff
    for (let i = 1; i < 32; i++) out[i] = inBuf[i] ^ (sep & 0xff)
    return { toBuffer: () => Buffer.from(out) }
  }),
}))

vi.mock("@obsidion/sdk", () => ({
  WebAuthnAlphaAuthProvider: class {},
}))

vi.mock("@obsidion/front-core", () => ({
  AccountStorage: { get: () => ({ getWebAuthnDataForCurrentAccount: async () => undefined }) },
  // After the F2 fix, MobileAlphaAuthService imports DOMAIN_SEPARATORS from
  // @obsidion/front-core instead of owning the table locally.
  DOMAIN_SEPARATORS: {
    "pending-store": 0x70535443,
  },
}))

const loadMasterSecretMock = vi.fn(async (): Promise<string | null> => null)
vi.mock("@obsidion/react-native-keys", () => ({
  SecureKeys: {
    loadMasterSecret: () => loadMasterSecretMock(),
    masterSecretExists: vi.fn().mockResolvedValue(true),
    storeMasterSecret: vi.fn().mockResolvedValue(undefined),
  },
}))

// Stub the passkey native module path — we never exercise it in these tests
// but the SUT's constructor instantiates PasskeyAPIMobile.
vi.mock("../src/platform/passkey/PasskeyAPIMobile", () => ({
  PasskeyAPIMobile: class {},
}))

// ---------------------------------------------------------------------------
// SUT import (after mocks)
// ---------------------------------------------------------------------------

import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"

const MSK_HEX_A = "0x" + "11".repeat(32)
const MSK_HEX_B = "0x" + "22".repeat(32)
const PENDING_STORE_SEPARATOR = 0x70535443

describe("MobileAlphaAuthService — process-lifetime MSK cache", () => {
  beforeEach(async () => {
    loadMasterSecretMock.mockReset()
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("caches the MSK across calls (single loadMasterSecret invocation)", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    const first = await svc.getSecretKey()
    const second = await svc.getSecretKey()
    const third = await svc.getSecretKey()

    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(first!.toBuffer().equals(second!.toBuffer())).toBe(true)
    expect(first!.toBuffer().equals(third!.toBuffer())).toBe(true)
  })

  it("does NOT re-load the MSK over time — cache is process-lifetime", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-30T00:00:00Z"))
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_A).mockResolvedValueOnce(MSK_HEX_B)
    const svc = new MobileAlphaAuthService()

    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    // Advance one full hour — well past any reasonable TTL.
    vi.advanceTimersByTime(60 * 60 * 1000)

    await svc.getSecretKey()
    // Still one call — no time-based invalidation.
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("does not cache anything when loadMasterSecret throws", async () => {
    loadMasterSecretMock.mockRejectedValueOnce(new Error("biometric cancelled"))
    const svc = new MobileAlphaAuthService()

    const first = await svc.getSecretKey()
    expect(first).toBeUndefined()

    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_A)
    const second = await svc.getSecretKey()
    expect(second).toBeDefined()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })

  it("getDerivedKey returns deterministic bytes for the same MSK", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    const k1 = await svc.getDerivedKey("pending-store")
    const k2 = await svc.getDerivedKey("pending-store")

    // Same instance returned for cache hits.
    expect(k1).toBe(k2)
    // Domain-separator wiring: first byte == (separator & 0xff).
    expect(k1[0]).toBe(PENDING_STORE_SEPARATOR & 0xff)
  })

  it("getDerivedKey caches the derivation; only one poseidon call per domain", async () => {
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    await svc.getDerivedKey("pending-store")
    await svc.getDerivedKey("pending-store")
    await svc.getDerivedKey("pending-store")

    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(1)
  })

  it("rejects unknown derived-key domains", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()
    await expect(svc.getDerivedKey("nope" as never)).rejects.toThrow(/Unknown derived-key domain/)
  })

  it("clear() wipes the MSK + derived-key cache so the next call reloads", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()
    await svc.getSecretKey()
    await svc.getDerivedKey("pending-store")
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    svc.clear()

    await svc.getSecretKey()
    await svc.getDerivedKey("pending-store")
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })
})

describe("MobileAlphaAuthService — in-flight de-duplication (FaceID prompt collapse)", () => {
  beforeEach(async () => {
    loadMasterSecretMock.mockReset()
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("two parallel getSecretKey calls share one loadMasterSecret round-trip", async () => {
    // Deferred resolution: the in-flight promise must be installed before
    // the second caller arrives, otherwise both would issue independent
    // SecureKeys reads — and on device, two FaceID prompts.
    let resolveLoad: (v: string) => void
    loadMasterSecretMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve
        }),
    )
    const svc = new MobileAlphaAuthService()

    const p1 = svc.getSecretKey()
    const p2 = svc.getSecretKey()
    const p3 = svc.getSecretKey()

    // The in-flight body is deferred to a microtask (Promise.resolve().then)
    // so synchronous throws can't escape the slot install. Flush microtasks
    // to let the body reach its first await.
    await Promise.resolve()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    resolveLoad!(MSK_HEX_A)
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])

    expect(r1!.toBuffer().equals(r2!.toBuffer())).toBe(true)
    expect(r1!.toBuffer().equals(r3!.toBuffer())).toBe(true)
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("two parallel getDerivedKey calls for the same domain share one poseidon call", async () => {
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)

    // Defer the derivation so both callers race the in-flight promise.
    let resolveDerive: (v: { toBuffer: () => Buffer }) => void
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(
      () =>
        new Promise<{ toBuffer: () => Buffer }>((resolve) => {
          resolveDerive = resolve
        }) as unknown as ReturnType<typeof poseidon2HashWithSeparator>,
    )
    const svc = new MobileAlphaAuthService()

    // Warm the MSK cache first so getDerivedKey doesn't dedup at the MSK
    // layer — we want to assert the derived-key dedup specifically.
    await svc.getSecretKey()

    const p1 = svc.getDerivedKey("pending-store")
    const p2 = svc.getDerivedKey("pending-store")
    const p3 = svc.getDerivedKey("pending-store")

    // The derived-key body is also deferred to a microtask. Flush both the
    // body's `Promise.resolve().then` AND its first internal `await` so all
    // three callers register before we resolve. setTimeout(0) drains both
    // microtask + macrotask queues.
    await new Promise((r) => setTimeout(r, 0))
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(1)

    const out = new Uint8Array(32)
    out[0] = PENDING_STORE_SEPARATOR & 0xff
    resolveDerive!({ toBuffer: () => Buffer.from(out) })

    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1).toBe(r2)
    expect(r1).toBe(r3)
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(1)
  })

  it("in-flight MSK error rejects all parallel callers without caching", async () => {
    let rejectLoad: (e: Error) => void
    loadMasterSecretMock.mockImplementationOnce(
      () =>
        new Promise<string>((_, reject) => {
          rejectLoad = reject
        }),
    )
    const svc = new MobileAlphaAuthService()

    const p1 = svc.getSecretKey()
    const p2 = svc.getSecretKey()
    await Promise.resolve()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    rejectLoad!(new Error("biometric cancelled"))
    const [r1, r2] = await Promise.all([p1, p2])
    // SUT swallows errors and returns undefined.
    expect(r1).toBeUndefined()
    expect(r2).toBeUndefined()

    // Cache stays empty — next call retries.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_A)
    const r3 = await svc.getSecretKey()
    expect(r3).toBeDefined()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })

  it("after in-flight MSK resolves, subsequent calls hit the cache (no second round-trip)", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    await svc.getSecretKey()
    await svc.getSecretKey()
    await svc.getSecretKey()

    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })
})

describe("MobileAlphaAuthService — clear() during in-flight work", () => {
  beforeEach(() => {
    loadMasterSecretMock.mockReset()
  })

  it("clear() racing an in-flight MSK load does NOT resurrect cachedMSK", async () => {
    // Regression for Codex MUST-FIX: the IIFE used to write cachedMSK
    // unconditionally after the await. If clear() ran between in-flight
    // install and load resolution, the post-await write would re-install
    // the cache after logout. The identity guard fixes this.
    let resolveLoad: (v: string) => void
    loadMasterSecretMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve
        }),
    )
    const svc = new MobileAlphaAuthService()

    const inFlight = svc.getSecretKey()
    // Let the body reach its first await so the load is actually pending.
    await Promise.resolve()
    // clear() runs while load is pending.
    svc.clear()
    resolveLoad!(MSK_HEX_A)
    const fr = await inFlight
    // The in-flight caller still observes the loaded MSK (we don't break
    // their promise), but the cache must NOT have been re-installed.
    expect(fr).toBeDefined()

    // Next call: cache is empty, so a fresh load is issued.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    const second = await svc.getSecretKey()
    expect(second!.toBuffer().toString("hex")).toBe("22".repeat(32))
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })

  it("clear() racing an in-flight derived-key derivation does NOT resurrect the cache", async () => {
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)

    let resolveDerive: (v: { toBuffer: () => Buffer }) => void
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(
      () =>
        new Promise<{ toBuffer: () => Buffer }>((resolve) => {
          resolveDerive = resolve
        }) as unknown as ReturnType<typeof poseidon2HashWithSeparator>,
    )

    const svc = new MobileAlphaAuthService()
    await svc.getSecretKey()

    const inFlight = svc.getDerivedKey("pending-store")
    // Let the body reach its first await so the derivation is actually pending.
    await new Promise((r) => setTimeout(r, 0))
    svc.clear()
    const out = new Uint8Array(32)
    out[0] = PENDING_STORE_SEPARATOR & 0xff
    resolveDerive!({ toBuffer: () => Buffer.from(out) })
    await inFlight

    // Next call must re-load MSK + re-derive — cache was not resurrected.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    await svc.getDerivedKey("pending-store")
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(2)
  })
})

describe("MobileAlphaAuthService — pre-slot clear() race (Codex R2 MUST-FIX)", () => {
  beforeEach(async () => {
    loadMasterSecretMock.mockReset()
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("clear() racing getDerivedKey BEFORE the body installs its slot does NOT resurrect cache", async () => {
    // Codex R2 finding: the previous shape did `await this.getSecretKey()`
    // BEFORE installing the in-flight derived-key slot. If clear() raced
    // during that suspension, the in-flight map was empty (no fence), the
    // continuation installed a fresh derived promise, identity check
    // passed (slot was the new one we just installed), and
    // `cachedDerivedKeys.set(...)` resurrected the cache after logout.
    //
    // Fix: install the slot synchronously before any await so clear()
    // can fence by nulling the slot.
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)

    const svc = new MobileAlphaAuthService()
    // Warm the MSK cache so the inner getSecretKey hit is fast/synchronous-ish.
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    // Kick off a derived-key call but clear() before its body runs.
    const inFlight = svc.getDerivedKey("pending-store")
    svc.clear()
    // Let the deferred body run.
    await inFlight.catch(() => undefined)

    // Without the early identity-check, the stale body would call into
    // getSecretKey, see empty cache, install a fresh MSK slot, load from
    // Keychain, and resurrect cachedMSK after clear(). With the fix the
    // body bails before calling getSecretKey, so no extra load fires.
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(0)

    // Direct getSecretKey after clear must re-load (cache really is empty).
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })
})

describe("MobileAlphaAuthService.get() — process-wide singleton", () => {
  it("returns the same instance across multiple get() calls", () => {
    const a = MobileAlphaAuthService.get()
    const b = MobileAlphaAuthService.get()
    expect(a).toBe(b)
  })
})
