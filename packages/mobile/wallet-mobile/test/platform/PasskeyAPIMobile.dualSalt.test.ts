import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Minimal Fr for the transitive mskPrf import — createNewWebauthnCredential
// returns raw PRF bytes and never derives, so this is never exercised.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    static fromBufferReduce(_buf: Buffer | Uint8Array): Fr {
      return new Fr()
    }
  }
  return { Fr }
})

const createPlatformKeyMock = vi.fn()
const getPlatformKeyMock = vi.fn()
const createSecurityKeyMock = vi.fn()
const getSecurityKeyMock = vi.fn()
vi.mock("react-native-passkey", () => ({
  Passkey: {
    createPlatformKey: (req: unknown) => createPlatformKeyMock(req),
    getPlatformKey: (req: unknown) => getPlatformKeyMock(req),
    createSecurityKey: (req: unknown) => createSecurityKeyMock(req),
    getSecurityKey: (req: unknown) => getSecurityKeyMock(req),
  },
}))

import { Platform } from "react-native"
import { PasskeyAPIMobile } from "../../src/platform/passkey/PasskeyAPIMobile"

const ZERO_AAGUID = "00000000-0000-0000-0000-000000000000"
const GPM_AAGUID = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"
const ONEPASSWORD_AAGUID = "bada5566-a7aa-401f-bd96-45619a55120d"

// ── Minimal WebAuthn attestationObject fixture ──────────────────────────────
// CBOR map { "authData": <bytes>, "fmt": "none", "attStmt": {} } where authData
// = rpIdHash(32) + flags(1) + signCount(4) + aaguid(16) + credIdLen(2) +
// credId(2) + COSE_Key(EC2). Just enough for extractPublicKeyFromAttestation +
// parseAaguidFromAttestation.
function buildCoseEc2(x: Buffer, y: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ])
}

function buildAttestationObject(aaguidHex: string, flags = 0x45): string {
  const rpIdHash = Buffer.alloc(32, 0)
  const flagsByte = Buffer.from([flags]) // UP|UV|AT = 0x45
  const signCount = Buffer.alloc(4, 0)
  const aaguid = Buffer.from(aaguidHex.replace(/-/g, ""), "hex")
  const credIdLen = Buffer.from([0x00, 0x02])
  const credId = Buffer.alloc(2, 0xcc)
  const cose = buildCoseEc2(Buffer.alloc(32, 0x11), Buffer.alloc(32, 0x22))
  const authData = Buffer.concat([rpIdHash, flagsByte, signCount, aaguid, credIdLen, credId, cose])

  // attestationObject: a3 + "authData":<bstr> + "fmt":"none" + "attStmt":{}
  const authDataKey = Buffer.concat([Buffer.from([0x68]), Buffer.from("authData")])
  const authDataVal = Buffer.concat([Buffer.from([0x58, authData.length]), authData]) // bstr, 1-byte len
  const fmt = Buffer.concat([Buffer.from([0x63]), Buffer.from("fmt"), Buffer.from([0x64]), Buffer.from("none")])
  const attStmt = Buffer.concat([Buffer.from([0x67]), Buffer.from("attStmt"), Buffer.from([0xa0])])
  const cbor = Buffer.concat([Buffer.from([0xa3]), authDataKey, authDataVal, fmt, attStmt])

  return cbor.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

const PRF_FIRST = new Uint8Array(32).fill(0x11)
const PRF_SECOND = new Uint8Array(32).fill(0x22)

describe("PasskeyAPIMobile — dual-salt + AAGUID slot pick", () => {
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    createPlatformKeyMock.mockReset()
    getPlatformKeyMock.mockReset()
    createSecurityKeyMock.mockReset()
    getSecurityKeyMock.mockReset()
  })

  it("sends BOTH PRF salts as Uint8Arrays (never number[]) in the create request", async () => {
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-1",
      rawId: "cred-1",
      response: { attestationObject: buildAttestationObject(ZERO_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST, second: PRF_SECOND } } },
    })

    await api.createNewWebauthnCredential("@alice")

    const req = createPlatformKeyMock.mock.calls[0][0]
    expect(req.extensions.prf.eval.first).toBeInstanceOf(Uint8Array)
    expect(req.extensions.prf.eval.second).toBeInstanceOf(Uint8Array)
    expect(Array.isArray(req.extensions.prf.eval.first)).toBe(false)
  })

  it("iCloud (zero AAGUID) → slot 'first', returns the first slot's PRF output", async () => {
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-1",
      rawId: "cred-1",
      response: { attestationObject: buildAttestationObject(ZERO_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST, second: PRF_SECOND } } },
    })

    const result = await api.createNewWebauthnCredential("@alice")

    expect(result.prfSlot).toBe("first")
    expect(result.prfAaguid).toBe(ZERO_AAGUID)
    expect(result.prfOutput).toEqual(PRF_FIRST)
  })

  it("1Password AAGUID → slot 'first', returns the first slot's PRF output", async () => {
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-1p",
      rawId: "cred-1p",
      response: { attestationObject: buildAttestationObject(ONEPASSWORD_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST, second: PRF_SECOND } } },
    })

    const result = await api.createNewWebauthnCredential("@alice")

    expect(result.prfSlot).toBe("first")
    expect(result.prfAaguid).toBe(ONEPASSWORD_AAGUID)
    expect(result.prfOutput).toEqual(PRF_FIRST)
  })

  it("GPM with NO PRF at create → chained assertion → uses the SECOND slot (not first)", async () => {
    // GPM AAGUID → slot "second". Create returns no PRF, so the code chains an
    // assertion (getPlatformKey) and must index prfOutputs.second.
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-gpm",
      rawId: "cred-gpm",
      response: { attestationObject: buildAttestationObject(GPM_AAGUID) },
      clientExtensionResults: undefined,
    })
    getPlatformKeyMock.mockResolvedValue({
      id: "cred-gpm",
      rawId: "cred-gpm",
      type: "public-key",
      response: {
        clientDataJSON: Buffer.from('{"type":"webauthn.get","challenge":"x"}').toString("base64url"),
        authenticatorData: Buffer.alloc(37, 0).toString("base64url"),
        signature: Buffer.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]).toString("base64url"),
        userHandle: "",
      },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST, second: PRF_SECOND } } },
    })

    const result = await api.createNewWebauthnCredential("@bob")

    expect(result.prfSlot).toBe("second")
    expect(result.prfAaguid).toBe(GPM_AAGUID)
    expect(result.prfOutput).toEqual(PRF_SECOND) // NOT PRF_FIRST
  })

  it("fails closed (throws) on a malformed attestation (AT flag unset)", async () => {
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-x",
      rawId: "cred-x",
      response: { attestationObject: buildAttestationObject(ZERO_AAGUID, 0x01) }, // no AT flag
      clientExtensionResults: { prf: { results: { first: PRF_FIRST } } },
    })

    await expect(api.createNewWebauthnCredential("@x")).rejects.toThrow(/attested credential data/i)
  })
})

describe("PasskeyAPIMobile — security-key dispatch (U6)", () => {
  const YUBIKEY_AAGUID = "cb69481e-8ff7-4039-93ec-0a2729a154a8"
  const ORIGINAL_OS = Platform.OS
  const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    createPlatformKeyMock.mockReset()
    getPlatformKeyMock.mockReset()
    createSecurityKeyMock.mockReset()
    getSecurityKeyMock.mockReset()
    // Security-key create requires iOS 26.4 (the U3 floor); satisfy it for these
    // dispatch tests — the floor itself is covered separately below.
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "26.4"
  })

  afterEach(() => {
    ;(Platform as { OS: string }).OS = ORIGINAL_OS
    ;(Platform as { Version?: unknown }).Version = ORIGINAL_VERSION
  })

  it("default routes to the PLATFORM authenticator, not the security key", async () => {
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-1",
      rawId: "cred-1",
      response: { attestationObject: buildAttestationObject(ZERO_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST } } },
    })

    await api.createNewWebauthnCredential("@alice")

    expect(createPlatformKeyMock).toHaveBeenCalledTimes(1)
    expect(createSecurityKeyMock).not.toHaveBeenCalled()
  })

  it("'security-key' routes to createSecurityKey with cross-platform attachment, slot 'first'", async () => {
    createSecurityKeyMock.mockResolvedValue({
      id: "cred-yk",
      rawId: "cred-yk",
      response: { attestationObject: buildAttestationObject(YUBIKEY_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST } } },
    })

    const result = await api.createNewWebauthnCredential("@alice", "security-key")

    expect(createSecurityKeyMock).toHaveBeenCalledTimes(1)
    expect(createPlatformKeyMock).not.toHaveBeenCalled()
    const req = createSecurityKeyMock.mock.calls[0][0]
    expect(req.authenticatorSelection.authenticatorAttachment).toBe("cross-platform")
    expect(result.prfSlot).toBe("first") // Apple security-key path contextualizes like iCloud
  })

  it("security-key with no PRF at create AND a failed chained assertion → throws a clean error (not swallowed)", async () => {
    createSecurityKeyMock.mockResolvedValue({
      id: "cred-yk",
      rawId: "cred-yk",
      response: { attestationObject: buildAttestationObject(YUBIKEY_AAGUID) },
      clientExtensionResults: undefined,
    })
    getSecurityKeyMock.mockRejectedValue(new Error("key removed"))

    await expect(api.createNewWebauthnCredential("@alice", "security-key")).rejects.toThrow(
      /Security-key PRF assertion failed/i,
    )
  })
})

describe("PasskeyAPIMobile — iOS 18 PRF floor (gate at the create/recover entry points)", () => {
  const YUBIKEY_AAGUID = "cb69481e-8ff7-4039-93ec-0a2729a154a8"
  const ORIGINAL_OS = Platform.OS
  const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    createPlatformKeyMock.mockReset()
    getPlatformKeyMock.mockReset()
    createSecurityKeyMock.mockReset()
    getSecurityKeyMock.mockReset()
  })

  afterEach(() => {
    ;(Platform as { OS: string }).OS = ORIGINAL_OS
    ;(Platform as { Version?: unknown }).Version = ORIGINAL_VERSION
  })

  function setIosVersion(version: string): void {
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = version
  }

  it("platform create on iOS 17 throws BEFORE minting — createPlatformKey is never called", async () => {
    setIosVersion("17.5")
    await expect(api.createNewWebauthnCredential("@alice")).rejects.toThrow(/iOS 18/)
    expect(createPlatformKeyMock).not.toHaveBeenCalled()
  })

  it("recover on iOS 17 throws BEFORE any assertion — getPlatformKey is never called", async () => {
    setIosVersion("17.5")
    await expect(api.recoverWebauthnCredential("cred-1")).rejects.toThrow(/iOS 18/)
    expect(getPlatformKeyMock).not.toHaveBeenCalled()
  })

  it("rotation (requirePlatformPrf:false) is exempt — mints a replacement signer on iOS 17", async () => {
    setIosVersion("17.5")
    createPlatformKeyMock.mockResolvedValue({
      id: "cred-rot",
      rawId: "cred-rot",
      response: { attestationObject: buildAttestationObject(ZERO_AAGUID) },
      clientExtensionResults: { prf: { results: { first: PRF_FIRST } } },
    })

    const result = await api.createNewWebauthnCredential("@alice", "platform", {
      requirePlatformPrf: false,
    })

    expect(createPlatformKeyMock).toHaveBeenCalledTimes(1)
    expect(result.credentialId).toBe("cred-rot")
  })

  it("security-key create on iOS 17 throws the 26.4 floor BEFORE minting — createSecurityKey is never called", async () => {
    setIosVersion("17.5")
    // Security keys have their own, higher floor (iOS 26.4) — they do NOT fall
    // through the platform-18 floor; below 26.4 they fail fast before the key
    // is ever touched.
    await expect(api.createNewWebauthnCredential("@alice", "security-key")).rejects.toThrow(/26\.4/)
    expect(createSecurityKeyMock).not.toHaveBeenCalled()
    expect(createPlatformKeyMock).not.toHaveBeenCalled()
  })
})
