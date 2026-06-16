import { beforeEach, describe, expect, it, vi } from "vitest"

// ---------------------------------------------------------------------------
// Module-level mocks — same scaffolding as MobileAlphaAuthService.cache.test.ts.
// ---------------------------------------------------------------------------

vi.mock("@aztec/aztec.js/fields", () => {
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

vi.mock("@obsidion/sdk", () => ({
  WebAuthnAlphaAuthProvider: class {},
}))

vi.mock("@obsidion/front-core", () => ({
  AccountStorage: { get: () => ({ getWebAuthnDataForCurrentAccount: async () => undefined }) },
  DOMAIN_SEPARATORS: {} as Record<string, number>,
  deriveKeyFromSecret: async () => new Uint8Array(32),
}))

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

const createNewWebauthnCredentialMock = vi.fn(
  async (
    _accountName: string,
  ): Promise<{ credentialId: string; pubkey: Buffer; prfOutput?: Uint8Array }> => ({
    credentialId: "test-credential-id",
    pubkey: Buffer.alloc(64, 0xaa),
  }),
)
const recoverWebauthnCredentialMock = vi.fn(
  async (
    _credentialId?: string,
    _expectedPublicKey?: string,
  ): Promise<{ id: string; publicKey: string; userHandle: string; prfOutput?: Uint8Array }> => ({
    id: "recovered-credential-id",
    publicKey: "0x" + "bb".repeat(64),
    userHandle: "0x",
  }),
)
vi.mock("../src/platform/passkey/PasskeyAPIMobile", () => ({
  PasskeyAPIMobile: class {
    createNewWebauthnCredential = (accountName: string) =>
      createNewWebauthnCredentialMock(accountName)
    recoverWebauthnCredential = (credentialId?: string, expectedPublicKey?: string) =>
      recoverWebauthnCredentialMock(credentialId, expectedPublicKey)
  },
}))

// recoverPasskey consults the synced identity map for the credential's
// stored pubkey (single-prompt login).
const identityMapLookupMock = vi.fn(
  async (_credentialId: string): Promise<{ pubkey?: string } | null> => null,
)
vi.mock("../src/platform/passkey/PasskeyIdentityMapStore", () => ({
  PasskeyIdentityMapStore: {
    get: () => ({ lookup: (credentialId: string) => identityMapLookupMock(credentialId) }),
  },
}))

// ---------------------------------------------------------------------------
// SUT import (after mocks)
// ---------------------------------------------------------------------------

import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"

const MSK_HEX_A = "0x" + "11".repeat(32)
const PRF_BYTES = new Uint8Array(32).fill(0x42)
// The mocked Fr.fromBufferReduce is byte-identity, so the derived MSK is the
// PRF output verbatim.
const PRF_DERIVED_HEX = "0x" + "42".repeat(32)

describe("MobileAlphaAuthService — PRF-derived MSK", () => {
  beforeEach(() => {
    loadMasterSecretMock.mockReset()
    loadMasterSecretMock.mockResolvedValue(null)
    storeMasterSecretMock.mockReset()
    storeMasterSecretMock.mockResolvedValue(undefined)
    deleteMasterSecretMock.mockReset()
    deleteMasterSecretMock.mockResolvedValue(true)
    createNewWebauthnCredentialMock.mockReset()
    createNewWebauthnCredentialMock.mockResolvedValue({
      credentialId: "test-credential-id",
      pubkey: Buffer.alloc(64, 0xaa),
    })
    recoverWebauthnCredentialMock.mockReset()
    recoverWebauthnCredentialMock.mockResolvedValue({
      id: "recovered-credential-id",
      publicKey: "0x" + "bb".repeat(64),
      userHandle: "0x",
    })
    identityMapLookupMock.mockReset()
    identityMapLookupMock.mockResolvedValue(null)
  })

  describe("createPasskey", () => {
    it("fresh account with PRF: persists and returns the PRF-derived MSK", async () => {
      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: PRF_BYTES,
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.createPasskey("Account 1")

      expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
      expect(storeMasterSecretMock).toHaveBeenCalledWith(PRF_DERIVED_HEX)
      expect(result.secretKey.toString()).toBe(PRF_DERIVED_HEX)

      // Cache is seeded with the derived MSK — no Keychain read needed.
      const fr = await svc.getSecretKey()
      expect(fr?.toString()).toBe(PRF_DERIVED_HEX)
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("fresh account without PRF (iOS < 18): throws — no random fallback exists", async () => {
      const svc = new MobileAlphaAuthService()

      await expect(svc.createPasskey("Account 1")).rejects.toThrow("did not return a PRF output")
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("signing-key rotation: keeps the existing MSK and ignores the new credential's PRF", async () => {
      loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
      const svc = new MobileAlphaAuthService()
      await svc.getSecretKey() // warm the cache — recoverSigningKey's precondition

      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "rotated-credential-id",
        pubkey: Buffer.alloc(64, 0xcc),
        prfOutput: PRF_BYTES,
      })

      const result = await svc.createPasskey("Account 1")

      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
      expect(result.secretKey.toString()).toBe(MSK_HEX_A)

      // The cached MSK is untouched.
      const fr = await svc.getSecretKey()
      expect(fr?.toString()).toBe(MSK_HEX_A)
    })
  })

  describe("recoverPasskey", () => {
    it("regenerates the MSK from the PRF and reseeds the Keychain (login after reinstall)", async () => {
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutput: PRF_BYTES,
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("recovered-credential-id")

      expect(recoverWebauthnCredentialMock).toHaveBeenCalledWith(
        "recovered-credential-id",
        undefined,
      )
      expect(result.secretKey.toString()).toBe(PRF_DERIVED_HEX)
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
      expect(storeMasterSecretMock).toHaveBeenCalledWith(PRF_DERIVED_HEX)
      // The (possibly empty) Keychain slot is never consulted.
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)

      // Cache is seeded — subsequent reads stay in-process.
      const fr = await svc.getSecretKey()
      expect(fr?.toString()).toBe(PRF_DERIVED_HEX)
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("passes the identity map's stored pubkey through for single-prompt recovery", async () => {
      const storedPubkey = "cd".repeat(64)
      identityMapLookupMock.mockResolvedValue({ pubkey: storedPubkey })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + storedPubkey,
        userHandle: "0x",
        prfOutput: PRF_BYTES,
      })
      const svc = new MobileAlphaAuthService()

      await svc.recoverPasskey("recovered-credential-id")

      expect(identityMapLookupMock).toHaveBeenCalledWith("recovered-credential-id")
      expect(recoverWebauthnCredentialMock).toHaveBeenCalledWith(
        "recovered-credential-id",
        storedPubkey,
      )
    })

    it("tolerates an identity map read failure (falls back to two-assertion recovery)", async () => {
      identityMapLookupMock.mockRejectedValue(new Error("keychain unavailable"))
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutput: PRF_BYTES,
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("recovered-credential-id")

      expect(recoverWebauthnCredentialMock).toHaveBeenCalledWith(
        "recovered-credential-id",
        undefined,
      )
      expect(result.secretKey.toString()).toBe(PRF_DERIVED_HEX)
    })

    it("without PRF: throws — there is deliberately no local fallback", async () => {
      // Even with an MSK sitting in the Keychain, a credential that can't
      // regenerate it via PRF must not log in.
      loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
      const svc = new MobileAlphaAuthService()

      await expect(svc.recoverPasskey()).rejects.toThrow("did not return a PRF output")
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
    })
  })
})
