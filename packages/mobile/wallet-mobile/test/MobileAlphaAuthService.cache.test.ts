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
  // @obsidion/front-core instead of owning the table locally. Stub the
  // table here with the same selector value so the cache tests still
  // exercise the production "pending-store" wiring.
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

// AppState mock — capture the registered listener so the test can fire it.
let appStateListener: ((s: string) => void) | undefined
const appStateRemove = vi.fn(() => {
  appStateListener = undefined
})
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (event: string, cb: (s: string) => void) => {
      expect(event).toBe("change")
      appStateListener = cb
      return { remove: appStateRemove }
    },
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

describe("MobileAlphaAuthService — session-scoped MSK cache", () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-30T00:00:00Z"))
    loadMasterSecretMock.mockReset()
    appStateRemove.mockClear()
    appStateListener = undefined
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    vi.mocked(poseidon2HashWithSeparator).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("caches the MSK across calls within TTL (single loadMasterSecret invocation)", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    const first = await svc.getSecretKey()
    const second = await svc.getSecretKey()

    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(first!.toBuffer().equals(second!.toBuffer())).toBe(true)
  })

  it("re-loads after TTL expiry", async () => {
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_A).mockResolvedValueOnce(MSK_HEX_B)
    const svc = new MobileAlphaAuthService()

    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    // Advance just past the 5-minute TTL.
    vi.advanceTimersByTime(5 * 60 * 1000 + 1)

    const refreshed = await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
    expect(refreshed!.toBuffer().toString("hex")).toBe("22".repeat(32))
  })

  it("clears the MSK cache on AppState 'background'", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
    expect(appStateListener).toBeDefined()

    appStateListener!("background")

    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })

  it("clears the MSK cache on AppState 'inactive' but not on 'active'", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()
    await svc.getSecretKey()

    appStateListener!("active")
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)

    appStateListener!("inactive")
    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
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

  it("invalidates derived-key cache when the underlying MSK rotates after TTL", async () => {
    loadMasterSecretMock.mockResolvedValueOnce(MSK_HEX_A).mockResolvedValueOnce(MSK_HEX_B)
    const svc = new MobileAlphaAuthService()

    const before = await svc.getDerivedKey("pending-store")
    expect(before[1]).toBe(0x11 ^ (PENDING_STORE_SEPARATOR & 0xff))

    vi.advanceTimersByTime(5 * 60 * 1000 + 1)

    const after = await svc.getDerivedKey("pending-store")
    // Same separator, different MSK ⇒ different bytes from index 1 onwards.
    expect(after[1]).toBe(0x22 ^ (PENDING_STORE_SEPARATOR & 0xff))
    expect(Buffer.from(before).equals(Buffer.from(after))).toBe(false)
  })

  it("background event also clears derived-key cache", async () => {
    const { poseidon2HashWithSeparator } = await import("@aztec/foundation/crypto/poseidon")
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()

    await svc.getDerivedKey("pending-store")
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(1)

    appStateListener!("background")

    await svc.getDerivedKey("pending-store")
    // Both MSK and derived re-derived after background.
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
    expect(vi.mocked(poseidon2HashWithSeparator)).toHaveBeenCalledTimes(2)
  })

  it("rejects unknown derived-key domains", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()
    await expect(svc.getDerivedKey("nope" as never)).rejects.toThrow(/Unknown derived-key domain/)
  })

  it("clear() removes the AppState listener and wipes the cache", async () => {
    loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
    const svc = new MobileAlphaAuthService()
    await svc.getSecretKey()
    expect(appStateListener).toBeDefined()

    svc.clear()
    expect(appStateRemove).toHaveBeenCalledTimes(1)
    expect(appStateListener).toBeUndefined()

    await svc.getSecretKey()
    expect(loadMasterSecretMock).toHaveBeenCalledTimes(2)
  })
})
