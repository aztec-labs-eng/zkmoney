import { beforeEach, describe, expect, it, vi } from "vitest"

// U4: the per-account sign closure must dispatch by authenticatorType so a
// security-key account signs via getSecurityKey (not the platform sheet),
// including after an app restart (the type is read from local WebAuthnData).

// Minimal Fr (byte-identity) so MobileAlphaAuthService's module load is cheap.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    constructor(public readonly bytes: Uint8Array) {}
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

// Capture the signFn passed to the provider so we can invoke it directly,
// without the real createAuthWit / witness machinery.
let capturedSignFn: ((challenge: Buffer) => Promise<unknown>) | undefined
vi.mock("@obsidion/sdk", () => ({
  WebAuthnAlphaAuthProvider: class {
    constructor(
      _x: Buffer,
      _y: Buffer,
      public signFn: (challenge: Buffer) => Promise<unknown>,
    ) {
      capturedSignFn = signFn
    }
  },
}))

// Stored WebAuthnData for the restart path; mutated per test.
let storedWebAuthnData: {
  credentialId: string
  pubkey: string
  authenticatorType?: "platform" | "security-key"
} | null = null
vi.mock("@obsidion/front-core", () => ({
  AccountStorage: { get: () => ({ getWebAuthnDataForCurrentAccount: async () => storedWebAuthnData }) },
  DOMAIN_SEPARATORS: {} as Record<string, number>,
  deriveKeyFromSecret: async () => new Uint8Array(32),
}))

const signMock = vi.fn(
  async (_challengeHex: string, _credentialId?: string, _opts?: { authenticatorType?: string }) => ({
    signature: "0x" + "00".repeat(64),
    webauthn: { authenticatorData: "0x" + "00".repeat(37), clientDataJSON: "{}" },
  }),
)
vi.mock("../src/platform/passkey/PasskeyAPIMobile", () => ({
  PasskeyAPIMobile: class {
    sign = (challengeHex: string, credentialId?: string, opts?: { authenticatorType?: string }) =>
      signMock(challengeHex, credentialId, opts)
  },
}))

vi.mock("../src/platform/passkey/PasskeyIdentityMapStore", () => ({
  PasskeyIdentityMapStore: { get: () => ({ lookup: async () => null, upsert: async () => undefined }) },
}))

vi.mock("@obsidion/react-native-keys", () => ({
  SecureKeys: {
    loadMasterSecret: async () => null,
    storeMasterSecret: async () => undefined,
    deleteMasterSecret: async () => true,
  },
}))

import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"

const PUBKEY_HEX = "ab".repeat(64) // 64 bytes x||y

describe("MobileAlphaAuthService — sign dispatch (U4)", () => {
  beforeEach(() => {
    capturedSignFn = undefined
    signMock.mockClear()
    storedWebAuthnData = null
  })

  async function buildSignFnFromStoredAccount(): Promise<(c: Buffer) => Promise<unknown>> {
    const svc = new MobileAlphaAuthService()
    await svc.getAuthProvider() // rebuilds the closure from AccountStorage (restart path)
    expect(capturedSignFn).toBeDefined()
    return capturedSignFn!
  }

  it("a security-key account signs via getSecurityKey after restart (no prior create/recover)", async () => {
    storedWebAuthnData = { credentialId: "cred-yk", pubkey: PUBKEY_HEX, authenticatorType: "security-key" }
    const signFn = await buildSignFnFromStoredAccount()

    await signFn(Buffer.alloc(32, 0x11))

    expect(signMock).toHaveBeenCalledTimes(1)
    // The ongoing signer FORCES the account's authenticator via `mode`.
    expect(signMock.mock.calls[0][2]).toEqual({ mode: "security-key" })
    expect(signMock.mock.calls[0][1]).toBe("cred-yk")
  })

  it("a platform account signs via the platform path", async () => {
    storedWebAuthnData = { credentialId: "cred-p", pubkey: PUBKEY_HEX, authenticatorType: "platform" }
    const signFn = await buildSignFnFromStoredAccount()

    await signFn(Buffer.alloc(32, 0x22))

    expect(signMock.mock.calls[0][2]).toEqual({ mode: "platform" })
  })

  it("a legacy account with no stored authenticatorType defaults to platform", async () => {
    storedWebAuthnData = { credentialId: "cred-legacy", pubkey: PUBKEY_HEX }
    const signFn = await buildSignFnFromStoredAccount()

    await signFn(Buffer.alloc(32, 0x33))

    expect(signMock.mock.calls[0][2]).toEqual({ mode: "platform" })
  })
})
