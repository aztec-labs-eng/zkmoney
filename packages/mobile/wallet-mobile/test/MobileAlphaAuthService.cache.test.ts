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
    static fromBufferReduce(buf: Buffer | Uint8Array): Fr {
      return new Fr(new Uint8Array(buf))
    }
    toBuffer(): Buffer {
      return Buffer.from(this.bytes)
    }
    toString(): string {
      return "0x" + Buffer.from(this.bytes).toString("hex")
    }
  }
  return { Fr }
})

vi.mock("@aztec/foundation/crypto/poseidon", () => ({
  poseidon2HashWithSeparator: vi.fn(
    async (input: Array<{ toBuffer: () => Buffer }>, sep: number) => {
      // Deterministic fake derivation: first byte = (separator & 0xff), rest =
      // first input's bytes XOR (sep & 0xff). Lets the test detect both
      // domain-separator wiring and stale-cache leakage.
      const inBuf = input[0].toBuffer()
      const out = new Uint8Array(32)
      out[0] = sep & 0xff
      for (let i = 1; i < 32; i++) out[i] = inBuf[i] ^ (sep & 0xff)
      return { toBuffer: () => Buffer.from(out) }
    },
  ),
}))

vi.mock("@obsidion/sdk", () => ({
  WebAuthnAlphaAuthProvider: class {},
}))

vi.mock("@obsidion/front-core", () => {
  // Declared INSIDE the factory: vi.mock is hoisted, so referencing a top-level
  // const here would hit the TDZ.
  const DOMAIN_SEPARATORS = { "pending-store": 0x70535443 } as Record<string, number>
  return {
    AccountStorage: { get: () => ({ getWebAuthnDataForCurrentAccount: async () => undefined }) },
    // MobileAlphaAuthService imports DOMAIN_SEPARATORS from @obsidion/front-core
    // (for its early unknown-domain guard) instead of owning the table locally.
    DOMAIN_SEPARATORS,
    // `getDerivedKey` now delegates to the shared `deriveKeyFromSecret`. Mirror
    // the real helper here, but dynamically import the MOCKED poseidon at call
    // time so the deterministic-fake derivation and the poseidon call-count /
    // fence assertions below keep working. (importActual would pull the real
    // poseidon, which can't serialize the mocked Fr.)
    deriveKeyFromSecret: async (secret: { toBuffer: () => Buffer }, domain: string) => {
      const separator = DOMAIN_SEPARATORS[domain]
      if (separator === undefined) {
        throw new Error(`Unknown derived-key domain: ${domain}`)
      }
      const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
      const derivedFr = await poseidon2HashWithSeparator([secret], separator)
      const key = new Uint8Array(derivedFr.toBuffer())
      if (key.length !== 32) {
        throw new Error(`Derived key for domain "${domain}" must be 32 bytes (got ${key.length})`)
      }
      return key
    },
  }
})

const loadMasterSecretMock = vi.fn(async (): Promise<string | null> => null)
const storeMasterSecretMock = vi.fn(async (_hex: string): Promise<void> => undefined)
const deleteMasterSecretMock = vi.fn(async (): Promise<boolean> => true)
vi.mock("@obsidion/react-native-keys", () => ({
  SecureKeys: {
    loadMasterSecret: () => loadMasterSecretMock(),
    storeMasterSecret: (hex: string) => storeMasterSecretMock(hex),
    deleteMasterSecret: () => deleteMasterSecretMock(),
  },
}))

// Stub the passkey native module path. createPasskey tests exercise
// createNewWebauthnCredential; the default mock returns a fake credential
// with a 64-byte pubkey buffer (32-byte X + 32-byte Y) and a PRF output
// (the MSK derives from it — a credential without PRF makes createPasskey
// throw). Override per-test to simulate user cancellation or iOS error.
const createNewWebauthnCredentialMock = vi.fn(
  async (
    _accountName: string,
  ): Promise<{ credentialId: string; pubkey: Buffer; prfOutput?: Uint8Array }> => ({
    credentialId: "test-credential-id",
    pubkey: Buffer.alloc(64, 0xaa),
    prfOutput: new Uint8Array(32).fill(0x42),
  }),
)
vi.mock("../src/platform/passkey/PasskeyAPIMobile", () => ({
  PasskeyAPIMobile: class {
    createNewWebauthnCredential = (accountName: string) =>
      createNewWebauthnCredentialMock(accountName)
  },
}))

// recoverPasskey + recordRecoveryMetadata consult the synced identity map.
const identityMapLookupMock = vi.fn(async (_credentialId: string): Promise<unknown> => null)
const identityMapUpsertMock = vi.fn(async (): Promise<void> => undefined)
vi.mock("../src/platform/passkey/PasskeyIdentityMapStore", () => ({
  PasskeyIdentityMapStore: {
    get: () => ({
      lookup: (credentialId: string) => identityMapLookupMock(credentialId),
      upsert: (...args: unknown[]) => identityMapUpsertMock(...(args as [])),
    }),
  },
}))

// ---------------------------------------------------------------------------
// SUT import (after mocks)
// ---------------------------------------------------------------------------

import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"
import { PasskeyCreateError } from "../src/platform/passkey/passkeyCreateError"

const MSK_HEX_A = "0x" + "11".repeat(32)
const MSK_HEX_B = "0x" + "22".repeat(32)
const PENDING_STORE_SEPARATOR = 0x70535443

describe("MobileAlphaAuthService — process-lifetime MSK cache", () => {
  beforeEach(async () => {
    loadMasterSecretMock.mockReset()
    storeMasterSecretMock.mockReset()
    storeMasterSecretMock.mockResolvedValue(undefined)
    deleteMasterSecretMock.mockReset()
    deleteMasterSecretMock.mockResolvedValue(true)
    createNewWebauthnCredentialMock.mockReset()
    createNewWebauthnCredentialMock.mockResolvedValue({
      credentialId: "test-credential-id",
      pubkey: Buffer.alloc(64, 0xaa),
      prfOutput: new Uint8Array(32).fill(0x42),
    })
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
    let markDeriveStarted: () => void = () => {}
    const deriveStarted = new Promise<void>((resolve) => {
      markDeriveStarted = resolve
    })
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(() => {
      markDeriveStarted()
      return new Promise<{ toBuffer: () => Buffer }>((resolve) => {
        resolveDerive = resolve
      }) as unknown as ReturnType<typeof poseidon2HashWithSeparator>
    })
    const svc = new MobileAlphaAuthService()

    // Warm the MSK cache first so getDerivedKey doesn't dedup at the MSK
    // layer — we want to assert the derived-key dedup specifically.
    await svc.getSecretKey()

    const p1 = svc.getDerivedKey("pending-store")
    const p2 = svc.getDerivedKey("pending-store")
    const p3 = svc.getDerivedKey("pending-store")

    // Wait for the mocked derivation itself instead of relying on a fixed
    // event-loop tick; Vite's dynamic import scheduling can vary in CI.
    await deriveStarted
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
    let markDeriveStarted: () => void = () => {}
    const deriveStarted = new Promise<void>((resolve) => {
      markDeriveStarted = resolve
    })
    vi.mocked(poseidon2HashWithSeparator).mockImplementationOnce(() => {
      markDeriveStarted()
      return new Promise<{ toBuffer: () => Buffer }>((resolve) => {
        resolveDerive = resolve
      }) as unknown as ReturnType<typeof poseidon2HashWithSeparator>
    })

    const svc = new MobileAlphaAuthService()
    await svc.getSecretKey()

    const inFlight = svc.getDerivedKey("pending-store")
    // Let the body reach the mocked derivation so it is actually pending.
    await deriveStarted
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

describe("MobileAlphaAuthService — pre-slot clear() race", () => {
  beforeEach(async () => {
    loadMasterSecretMock.mockReset()
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  it("clear() racing getDerivedKey BEFORE the body installs its slot does NOT resurrect cache", async () => {
    // The previous shape did `await this.getSecretKey()`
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

describe("MobileAlphaAuthService — createPasskey MSK gate", () => {
  // The default credential mock carries a PRF output of 0x42*32; the mocked
  // Fr.fromBufferReduce is byte-identity, so the derived MSK is this hex.
  const PRF_DERIVED_HEX = "0x" + "42".repeat(32)

  beforeEach(() => {
    loadMasterSecretMock.mockReset()
    storeMasterSecretMock.mockReset()
    storeMasterSecretMock.mockResolvedValue(undefined)
    deleteMasterSecretMock.mockReset()
    deleteMasterSecretMock.mockResolvedValue(true)
    createNewWebauthnCredentialMock.mockReset()
    createNewWebauthnCredentialMock.mockResolvedValue({
      credentialId: "test-credential-id",
      pubkey: Buffer.alloc(64, 0xaa),
      prfOutput: new Uint8Array(32).fill(0x42),
    })
    identityMapLookupMock.mockReset()
    identityMapLookupMock.mockResolvedValue(null)
    identityMapUpsertMock.mockReset()
    identityMapUpsertMock.mockResolvedValue(undefined)
  })

  it("cold-cache: derives the chosen-slot MSK but does NOT store or seed (commit does)", async () => {
    const svc = new MobileAlphaAuthService()

    const result = await svc.createPasskey("Account 1")

    // createPasskey no longer persists — the caller records metadata then commits.
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    expect(result.secretKey.toString()).toBe(PRF_DERIVED_HEX)

    // Cache is NOT seeded by createPasskey, so getSecretKey reads the Keychain.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("commitSecret stores the MSK and seeds the cache (the only commit point)", async () => {
    const svc = new MobileAlphaAuthService()

    const { secretKey, authProvider } = await svc.createPasskey("Account 1")
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)

    await svc.commitSecret({ secretKey, authProvider })
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(storeMasterSecretMock).toHaveBeenCalledWith(PRF_DERIVED_HEX)

    // Now the cache is seeded — no Keychain read.
    const fr = await svc.getSecretKey()
    expect(fr?.toString()).toBe(PRF_DERIVED_HEX)
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
  })

  it("cold-cache without a PRF output: throws — the MSK is never minted locally", async () => {
    createNewWebauthnCredentialMock.mockResolvedValueOnce({
      credentialId: "test-credential-id",
      pubkey: Buffer.alloc(64, 0xaa),
    })
    const svc = new MobileAlphaAuthService()

    // The create no-PRF throw is the typed PasskeyCreateError("no-prf") (retryable —
    // the provider was already accepted upstream), not a bare Error.
    const err = await svc.createPasskey("Account 1").then(
      () => {
        throw new Error("expected createPasskey to reject")
      },
      (e) => e,
    )
    expect(err).toBeInstanceOf(PasskeyCreateError)
    expect((err as PasskeyCreateError).kind).toBe("no-prf")
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)

    // Cache stays empty.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("warm cache (rotation): keeps the existing MSK, skips the store, ignores the credential PRF", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    // Populate cache via getSecretKey (the recoverSigningKey precondition).
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    const result = await svc.createPasskey("Account 1")

    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    expect(result.secretKey.toString()).toBe(MSK_HEX_A)
    // No additional load either, and the cache still holds the original MSK.
    const fr = await svc.getSecretKey()
    expect(fr?.toString()).toBe(MSK_HEX_A)
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("clear() racing the commit store does NOT seed cachedMSK", async () => {
    const svc = new MobileAlphaAuthService()
    const { secretKey, authProvider } = await svc.createPasskey("Account 1")

    // Make storeMasterSecret synchronously call clear() inside its body —
    // simulates a logout firing during the commit await.
    storeMasterSecretMock.mockImplementation(async () => {
      svc.clear()
    })
    await svc.commitSecret({ secretKey, authProvider })

    // Cache must NOT be seeded since clear() fired during the await.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    const fr = await svc.getSecretKey()
    expect(fr).toBeDefined()
    // Fresh load from Keychain because cache was not seeded.
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("commit store rejection: cachedMSK stays undefined, error propagates", async () => {
    const svc = new MobileAlphaAuthService()
    const { secretKey, authProvider } = await svc.createPasskey("Account 1")

    storeMasterSecretMock.mockRejectedValueOnce(new Error("Keychain unavailable"))
    await expect(svc.commitSecret({ secretKey, authProvider })).rejects.toThrow(
      "Keychain unavailable",
    )

    expect(deleteMasterSecretMock).toHaveBeenCalledTimes(0)

    // Cache is empty — next getSecretKey hits the Keychain.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("passkey-creation rejection in cold-cache: Keychain untouched, allows retry", async () => {
    createNewWebauthnCredentialMock.mockRejectedValueOnce(new Error("user cancelled"))
    const svc = new MobileAlphaAuthService()

    await expect(svc.createPasskey("Account 1")).rejects.toThrow("user cancelled")

    // createPasskey never writes the Keychain — a creation failure leaves it
    // untouched, no rollback.
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    expect(deleteMasterSecretMock).toHaveBeenCalledTimes(0)

    // The retry derives a fresh MSK from the new credential's PRF; the commit
    // is what persists it.
    const { secretKey, authProvider } = await svc.createPasskey("Account 2")
    await svc.commitSecret({ secretKey, authProvider })
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(storeMasterSecretMock).toHaveBeenLastCalledWith(PRF_DERIVED_HEX)
  })

  it("clear() during passkey creation: cachedProvider NOT cached, MSK NOT seeded, caller still receives provider", async () => {
    const svc = new MobileAlphaAuthService()

    // Fire clear() inside passkey creation — simulates logout mid-onboarding.
    createNewWebauthnCredentialMock.mockImplementation(async () => {
      svc.clear()
      return {
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: new Uint8Array(32).fill(0x42),
      }
    })

    const result = await svc.createPasskey("Account 1")
    expect(result.authProvider).toBeDefined()
    expect(result.credentialId).toBe("test-credential-id")

    // Cache must NOT be seeded post-clear.
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_B)
    const fr = await svc.getSecretKey()
    expect(fr).toBeDefined()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })

  it("recoverPasskey regenerates from PRF: no extra loadMasterSecret after getSecretKey", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    // Stub recoverWebauthnCredential on the passkey API mock to return a fake.
    // We need to add it to the PasskeyAPIMobile mock class — patch the
    // instance directly since the class definition is fixed at module scope.
    const passkeyApi = (
      svc as unknown as { passkeyAPI: { recoverWebauthnCredential: () => Promise<unknown> } }
    ).passkeyAPI
    passkeyApi.recoverWebauthnCredential = vi.fn(async () => ({
      id: "recovered-credential-id",
      publicKey: "0x" + "bb".repeat(64),
      userHandle: "0x",
      prfOutputs: { first: new Uint8Array(32).fill(0x42) },
    }))

    // First call populates cache.
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    // recoverPasskey produces the candidate from the PRF — no reseed, no second
    // loadMasterSecret.
    const result = await svc.recoverPasskey()
    expect(result.candidates.first?.toString()).toBe(PRF_DERIVED_HEX)
    expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
  })
})
