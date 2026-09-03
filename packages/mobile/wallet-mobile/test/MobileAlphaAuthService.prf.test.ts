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

const AAGUID_ICLOUD = "00000000-0000-0000-0000-000000000000"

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
  ): Promise<{
    credentialId: string
    pubkey: Buffer
    prfOutput?: Uint8Array
    prfSlot?: "first" | "second"
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
  }> => ({
    credentialId: "test-credential-id",
    pubkey: Buffer.alloc(64, 0xaa),
    authenticatorType: "platform",
  }),
)
const recoverWebauthnCredentialMock = vi.fn(
  async (
    _credentialId?: string,
    _expectedPublicKey?: string,
    _mode?: "combined" | "platform" | "security-key",
  ): Promise<{
    id: string
    publicKey: string
    userHandle: string
    prfOutputs?: { first?: Uint8Array; second?: Uint8Array }
    authenticatorType?: "platform" | "security-key"
  }> => ({
    id: "recovered-credential-id",
    publicKey: "0x" + "bb".repeat(64),
    userHandle: "0x",
  }),
)
vi.mock("../src/platform/passkey/PasskeyAPIMobile", () => ({
  PasskeyAPIMobile: class {
    createNewWebauthnCredential = (accountName: string) =>
      createNewWebauthnCredentialMock(accountName)
    recoverWebauthnCredential = (
      credentialId?: string,
      expectedPublicKey?: string,
      mode?: "combined" | "platform" | "security-key",
    ) => recoverWebauthnCredentialMock(credentialId, expectedPublicKey, mode)
  },
}))

// recoverPasskey consults the synced identity map for the credential's stored
// pubkey (single-prompt login) and its slot/address/isMskRoot record.
const identityMapLookupMock = vi.fn(
  async (
    _credentialId: string,
  ): Promise<{
    pubkey?: string
    prfSlot?: "first" | "second"
    l2Address?: string
    isMskRoot?: boolean
  } | null> => null,
)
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
      authenticatorType: "platform",
    })
    recoverWebauthnCredentialMock.mockReset()
    recoverWebauthnCredentialMock.mockResolvedValue({
      id: "recovered-credential-id",
      publicKey: "0x" + "bb".repeat(64),
      userHandle: "0x",
    })
    identityMapLookupMock.mockReset()
    identityMapLookupMock.mockResolvedValue(null)
    identityMapUpsertMock.mockReset()
    identityMapUpsertMock.mockResolvedValue(undefined)
  })

  describe("createPasskey", () => {
    it("fresh account with PRF: returns the chosen-slot MSK + slot/AAGUID, does NOT persist", async () => {
      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: PRF_BYTES,
        prfSlot: "second",
        prfAaguid: AAGUID_ICLOUD,
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.createPasskey("Account 1")

      expect(result.secretKey.toString()).toBe(PRF_DERIVED_HEX)
      expect(result.prfSlot).toBe("second")
      expect(result.prfAaguid).toBe(AAGUID_ICLOUD)
      // createPasskey no longer commits — the caller records metadata then commits.
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("fresh account without PRF (iOS < 18): throws typed 'no-prf' (retryable) — no random fallback exists", async () => {
      // The provider was already accepted upstream, so this is a retryable no-PRF
      // (not a provider-switch); the typed error carries the orphan credentialId.
      const svc = new MobileAlphaAuthService()

      const err = await svc.createPasskey("Account 1").then(
        () => {
          throw new Error("expected createPasskey to reject")
        },
        (e) => e,
      )
      expect(err).toBeInstanceOf(PasskeyCreateError)
      expect((err as PasskeyCreateError).kind).toBe("no-prf")
      expect((err as PasskeyCreateError).credentialId).toBe("test-credential-id")
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("warm cache: derives the MSK from the new credential's PRF and leaves the cache alone", async () => {
      loadMasterSecretMock.mockResolvedValue(MSK_HEX_A)
      const svc = new MobileAlphaAuthService()
      await svc.getSecretKey()

      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "second-credential-id",
        pubkey: Buffer.alloc(64, 0xcc),
        prfOutput: PRF_BYTES,
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
      })

      const result = await svc.createPasskey("Account 1")

      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
      expect(result.secretKey.toString()).not.toBe(MSK_HEX_A)
      expect(result.secretKey.toString()).toBe("0x" + "42".repeat(32))

      // The cached MSK is untouched.
      const fr = await svc.getSecretKey()
      expect(fr?.toString()).toBe(MSK_HEX_A)
    })

    it("returns the DETECTED authenticatorType 'platform' from the credential", async () => {
      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: PRF_BYTES,
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
        authenticatorType: "platform",
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.createPasskey("Account 1")
      expect(result.authenticatorType).toBe("platform")
    })

    it("returns the DETECTED authenticatorType from the credential, NOT the input mode", async () => {
      // The credential reports security-key even though no input requested it —
      // createPasskey must surface the detected type (it drives the no-backup
      // warning + the signer dispatch), never a "platform" input default.
      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: PRF_BYTES,
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
        authenticatorType: "security-key",
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.createPasskey("Account 1")
      expect(result.authenticatorType).toBe("security-key")
    })
  })

  describe("recordRecoveryMetadata", () => {
    it("persists authenticatorType to the synced identity map (U0 — previously dropped)", async () => {
      const svc = new MobileAlphaAuthService()

      await svc.recordRecoveryMetadata({
        credentialId: "test-credential-id",
        pubkey: "aa".repeat(64),
        l2Address: "0xabc",
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
        isMskRoot: true,
        authenticatorType: "security-key",
      })

      expect(identityMapUpsertMock).toHaveBeenCalledWith(
        "test-credential-id",
        expect.objectContaining({ authenticatorType: "security-key" }),
      )
    })

    it("forwards a platform authenticatorType too", async () => {
      const svc = new MobileAlphaAuthService()

      await svc.recordRecoveryMetadata({
        credentialId: "test-credential-id",
        pubkey: "aa".repeat(64),
        l2Address: "0xabc",
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
        isMskRoot: true,
        authenticatorType: "platform",
      })

      expect(identityMapUpsertMock).toHaveBeenCalledWith(
        "test-credential-id",
        expect.objectContaining({ authenticatorType: "platform" }),
      )
    })
  })

  describe("commitSecret", () => {
    it("persists the MSK to the Keychain and seeds the cache (the only commit point)", async () => {
      createNewWebauthnCredentialMock.mockResolvedValue({
        credentialId: "test-credential-id",
        pubkey: Buffer.alloc(64, 0xaa),
        prfOutput: PRF_BYTES,
        prfSlot: "first",
        prfAaguid: AAGUID_ICLOUD,
      })
      const svc = new MobileAlphaAuthService()
      const { secretKey, authProvider } = await svc.createPasskey("Account 1")

      // Before commit the MSK is not in the Keychain or cache.
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)

      await svc.commitSecret({ secretKey, authProvider })

      expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
      expect(storeMasterSecretMock).toHaveBeenCalledWith(PRF_DERIVED_HEX)
      // Cache is now seeded — no Keychain read needed.
      const fr = await svc.getSecretKey()
      expect(fr?.toString()).toBe(PRF_DERIVED_HEX)
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
    })
  })

  describe("recoverPasskey", () => {
    it("produces both candidates + the persisted slot/address WITHOUT reseeding", async () => {
      identityMapLookupMock.mockResolvedValue({
        prfSlot: "second",
        l2Address: "0xabc",
        isMskRoot: true,
      })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES, second: new Uint8Array(32).fill(0x43) },
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("recovered-credential-id")

      expect(result.candidateSource).toBe("webauthn")
      expect(result.preferredSlot).toBe("second")
      expect(result.hasPersistedSlot).toBe(true)
      expect(result.expectedAddress).toBe("0xabc")
      expect(result.candidates.first?.toString()).toBe(PRF_DERIVED_HEX)
      expect(result.candidates.second?.toString()).toBe("0x" + "43".repeat(32))
      // Recover never reseeds — commit happens only after the caller verifies.
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("defaults preferredSlot to 'first' with no expectedAddress when no record exists", async () => {
      identityMapLookupMock.mockResolvedValue(null)
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("recovered-credential-id")

      expect(result.preferredSlot).toBe("first")
      expect(result.hasPersistedSlot).toBe(false)
      expect(result.expectedAddress).toBeUndefined()
    })

    it("REJECTS (fails closed) a rotated, non-root credential", async () => {
      identityMapLookupMock.mockResolvedValue({ isMskRoot: false })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "rotated-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
      })
      const svc = new MobileAlphaAuthService()

      await expect(svc.recoverPasskey("rotated-credential-id")).rejects.toThrow(
        /rotated signing credential/i,
      )
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(0)
    })

    it("looks up the slot by the RESOLVED credentialId (discovery flow, undefined input)", async () => {
      identityMapLookupMock.mockResolvedValue({ prfSlot: "second", l2Address: "0xabc" })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "resolved-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES, second: PRF_BYTES },
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey(undefined)

      // The slot/address lookup uses the assertion-resolved id, not the input.
      expect(identityMapLookupMock).toHaveBeenCalledWith("resolved-id")
      expect(result.preferredSlot).toBe("second")
      expect(result.expectedAddress).toBe("0xabc")
    })

    it("passes the identity map's stored pubkey through for single-prompt recovery", async () => {
      const storedPubkey = "cd".repeat(64)
      identityMapLookupMock.mockResolvedValue({ pubkey: storedPubkey })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + storedPubkey,
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
      })
      const svc = new MobileAlphaAuthService()

      await svc.recoverPasskey("recovered-credential-id")

      expect(identityMapLookupMock).toHaveBeenCalledWith("recovered-credential-id")
      // Picker with no persisted authenticatorType → forced "platform" dispatch.
      expect(recoverWebauthnCredentialMock).toHaveBeenCalledWith(
        "recovered-credential-id",
        storedPubkey,
        "platform",
      )
    })

    it("tolerates an identity map read failure (still returns candidates, fails closed later)", async () => {
      identityMapLookupMock.mockRejectedValue(new Error("keychain unavailable"))
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("recovered-credential-id")

      expect(result.candidates.first?.toString()).toBe(PRF_DERIVED_HEX)
      // No record read → no expectedAddress → the caller fails closed.
      expect(result.expectedAddress).toBeUndefined()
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

    it("PICKER fails closed when the returned class disagrees with the persisted type (U4)", async () => {
      // A native/class-plumbing disagreement after a forced dispatch must not commit.
      identityMapLookupMock.mockResolvedValue({
        authenticatorType: "security-key",
        prfSlot: "first",
        l2Address: "0xabc",
        isMskRoot: true,
      })
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
        authenticatorType: "platform",
      })
      const svc = new MobileAlphaAuthService()

      await expect(svc.recoverPasskey("recovered-credential-id")).rejects.toThrow(
        /does not match the persisted authenticator type/i,
      )
    })

    it("DISCOVERY (no credentialId) reads the detected type from the combined-get response (U4)", async () => {
      // No synced entry → the type comes from the response class; a security-key
      // with no expectedAddress is the guarded no-anchor commit case.
      identityMapLookupMock.mockResolvedValue(null)
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "discovered-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
        authenticatorType: "security-key",
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey(undefined)

      // Discovery dispatches the COMBINED get (no forced type).
      expect(recoverWebauthnCredentialMock).toHaveBeenCalledWith(undefined, undefined, "combined")
      expect(result.authenticatorType).toBe("security-key")
      expect(result.expectedAddress).toBeUndefined()
    })

    it("PICKER preserves the pre-assertion anchor when the post-assertion lookup misses", async () => {
      // A picker recover (credentialId supplied) whose second lookup (by resolvedId)
      // transiently fails must NOT lose its expectedAddress and slip into the
      // no-anchor security-key commit. inputEntry (by credentialId) is the anchor.
      identityMapLookupMock
        .mockResolvedValueOnce({
          authenticatorType: "security-key",
          prfSlot: "first",
          l2Address: "0xanchor",
          isMskRoot: true,
          pubkey: "cc".repeat(64),
        })
        .mockResolvedValueOnce(null) // resolvedId lookup misses transiently
      recoverWebauthnCredentialMock.mockResolvedValue({
        id: "recovered-credential-id",
        publicKey: "0x" + "bb".repeat(64),
        userHandle: "0x",
        prfOutputs: { first: PRF_BYTES },
        authenticatorType: "security-key",
      })
      const svc = new MobileAlphaAuthService()

      const result = await svc.recoverPasskey("input-cred")

      // The anchor (and its slot/type) survive the missed second lookup → R10 still
      // has an address to verify against; no slide into the no-anchor commit.
      expect(result.expectedAddress).toBe("0xanchor")
      expect(result.preferredSlot).toBe("first")
      expect(result.authenticatorType).toBe("security-key")
    })
  })
})
