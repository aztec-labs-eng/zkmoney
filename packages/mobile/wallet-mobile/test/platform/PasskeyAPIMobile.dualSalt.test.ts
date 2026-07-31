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

const createMock = vi.fn() // Passkey.create — the COMBINED (non-forced) controller
const getMock = vi.fn() // Passkey.get — the COMBINED assertion controller
const createPlatformKeyMock = vi.fn()
const getPlatformKeyMock = vi.fn()
const createSecurityKeyMock = vi.fn()
const getSecurityKeyMock = vi.fn()
vi.mock("react-native-passkey", () => ({
  Passkey: {
    create: (req: unknown) => createMock(req),
    get: (req: unknown) => getMock(req),
    createPlatformKey: (req: unknown) => createPlatformKeyMock(req),
    getPlatformKey: (req: unknown) => getPlatformKeyMock(req),
    createSecurityKey: (req: unknown) => createSecurityKeyMock(req),
    getSecurityKey: (req: unknown) => getSecurityKeyMock(req),
  },
}))

import { Platform } from "react-native"
import { PasskeyAPIMobile } from "../../src/platform/passkey/PasskeyAPIMobile"
import { PasskeyCreateError } from "../../src/platform/passkey/passkeyCreateError"

const ZERO_AAGUID = "00000000-0000-0000-0000-000000000000"
const GPM_AAGUID = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"
const ONEPASSWORD_AAGUID = "bada5566-a7aa-401f-bd96-45619a55120d"
const YUBIKEY_AAGUID = "cb69481e-8ff7-4039-93ec-0a2729a154a8"
const UNKNOWN_AAGUID = "ffffffff-ffff-ffff-ffff-ffffffffffff"

/** Await a create that must reject with a typed PasskeyCreateError, returning it. */
async function expectCreateError(p: Promise<unknown>): Promise<PasskeyCreateError> {
  const err = await p.then(
    () => {
      throw new Error("expected createNewWebauthnCredential to reject")
    },
    (e) => e,
  )
  expect(err).toBeInstanceOf(PasskeyCreateError)
  return err as PasskeyCreateError
}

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
  const fmt = Buffer.concat([
    Buffer.from([0x63]),
    Buffer.from("fmt"),
    Buffer.from([0x64]),
    Buffer.from("none"),
  ])
  const attStmt = Buffer.concat([Buffer.from([0x67]), Buffer.from("attStmt"), Buffer.from([0xa0])])
  const cbor = Buffer.concat([Buffer.from([0xa3]), authDataKey, authDataVal, fmt, attStmt])

  return cbor.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

const PRF_FIRST = new Uint8Array(32).fill(0x11)
const PRF_SECOND = new Uint8Array(32).fill(0x22)

// A create result as the PATCHED native bridge returns it: the delegate-set
// `obsidionAuthenticatorClass` is what the wallet reads back to detect the type.
function createResult(opts: {
  id?: string
  aaguid: string
  cls?: "platform" | "security-key"
  prf?: { first?: Uint8Array; second?: Uint8Array }
  flags?: number
}) {
  const id = opts.id ?? "cred-1"
  return {
    id,
    rawId: id,
    response: { attestationObject: buildAttestationObject(opts.aaguid, opts.flags ?? 0x45) },
    clientExtensionResults: opts.prf ? { prf: { results: opts.prf } } : undefined,
    ...(opts.cls ? { obsidionAuthenticatorClass: opts.cls } : {}),
  }
}

function getAssertionResult(id: string, prf: { first?: Uint8Array; second?: Uint8Array }) {
  return {
    id,
    rawId: id,
    type: "public-key",
    response: {
      clientDataJSON: Buffer.from('{"type":"webauthn.get","challenge":"x"}').toString("base64url"),
      authenticatorData: Buffer.alloc(37, 0).toString("base64url"),
      signature: Buffer.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]).toString(
        "base64url",
      ),
      userHandle: "",
    },
    clientExtensionResults: { prf: { results: prf } },
  }
}

function resetAll(): void {
  createMock.mockReset()
  getMock.mockReset()
  createPlatformKeyMock.mockReset()
  getPlatformKeyMock.mockReset()
  createSecurityKeyMock.mockReset()
  getSecurityKeyMock.mockReset()
}

describe("PasskeyAPIMobile — dual-salt + AAGUID slot pick (platform default)", () => {
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    resetAll()
  })

  it("default (no mode) dispatches the PLATFORM controller — never combined or security-key", async () => {
    createPlatformKeyMock.mockResolvedValue(
      createResult({ aaguid: ZERO_AAGUID, cls: "platform", prf: { first: PRF_FIRST } }),
    )

    await api.createNewWebauthnCredential("@alice")

    expect(createPlatformKeyMock).toHaveBeenCalledTimes(1)
    expect(createMock).not.toHaveBeenCalled()
    expect(createSecurityKeyMock).not.toHaveBeenCalled()
  })

  it("sends BOTH PRF salts as Uint8Arrays (never number[]) in the create request", async () => {
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        aaguid: ZERO_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST, second: PRF_SECOND },
      }),
    )

    await api.createNewWebauthnCredential("@alice")

    const req = createPlatformKeyMock.mock.calls[0][0]
    expect(req.extensions.prf.eval.first).toBeInstanceOf(Uint8Array)
    expect(req.extensions.prf.eval.second).toBeInstanceOf(Uint8Array)
    expect(Array.isArray(req.extensions.prf.eval.first)).toBe(false)
  })

  it("iCloud (zero AAGUID) → slot 'first', returns the first slot's PRF output", async () => {
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        aaguid: ZERO_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST, second: PRF_SECOND },
      }),
    )

    const result = await api.createNewWebauthnCredential("@alice")

    expect(result.authenticatorType).toBe("platform")
    expect(result.prfSlot).toBe("first")
    expect(result.prfAaguid).toBe(ZERO_AAGUID)
    expect(result.prfOutput).toEqual(PRF_FIRST)
  })

  it("1Password AAGUID → slot 'first', returns the first slot's PRF output", async () => {
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        id: "cred-1p",
        aaguid: ONEPASSWORD_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST, second: PRF_SECOND },
      }),
    )

    const result = await api.createNewWebauthnCredential("@alice")

    expect(result.prfSlot).toBe("first")
    expect(result.prfAaguid).toBe(ONEPASSWORD_AAGUID)
    expect(result.prfOutput).toEqual(PRF_FIRST)
  })

  it("GPM with NO PRF at create → chained assertion → uses the SECOND slot (not first)", async () => {
    // GPM AAGUID → slot "second". Create returns no PRF, so the code chains an
    // assertion (force-getPlatformKey, since the detected class is platform) and
    // must index prfOutputs.second.
    createPlatformKeyMock.mockResolvedValue(
      createResult({ id: "cred-gpm", aaguid: GPM_AAGUID, cls: "platform" }),
    )
    getPlatformKeyMock.mockResolvedValue(
      getAssertionResult("cred-gpm", { first: PRF_FIRST, second: PRF_SECOND }),
    )

    const result = await api.createNewWebauthnCredential("@bob")

    expect(result.prfSlot).toBe("second")
    expect(result.prfAaguid).toBe(GPM_AAGUID)
    expect(result.prfOutput).toEqual(PRF_SECOND) // NOT PRF_FIRST
  })

  it("an unrecognized platform provider AAGUID → typed 'unsupported-provider' (not a bare Error)", async () => {
    // pickPrfSlot fails closed; createNewWebauthnCredential rethrows the typed
    // error carrying the provider AAGUID + the orphan credentialId.
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        id: "cred-unk",
        aaguid: UNKNOWN_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST },
      }),
    )

    const err = await expectCreateError(api.createNewWebauthnCredential("@alice"))
    expect(err.kind).toBe("unsupported-provider")
    expect(err.aaguid).toBe(UNKNOWN_AAGUID)
    expect(err.credentialId).toBe("cred-unk")
  })

  it("fails closed on a malformed attestation (AT flag unset) → typed 'unexpected' (orphan id preserved)", async () => {
    // The internal CBOR/attestation parse throw is reachable only after the
    // credential minted, so it's typed `unexpected` and keeps the orphan id.
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        id: "cred-x",
        aaguid: ZERO_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST },
        flags: 0x01,
      }),
    )

    const err = await expectCreateError(api.createNewWebauthnCredential("@x"))
    expect(err.kind).toBe("unexpected")
    expect(err.credentialId).toBe("cred-x")
  })

  it("fails closed (typed 'unexpected') when the native result carries NO authenticator class", async () => {
    // Detect-from-class must never silently default to platform — that would
    // mis-slot a security key and skip the no-backup warning.
    createPlatformKeyMock.mockResolvedValue(
      createResult({ id: "cred-noclass", aaguid: ZERO_AAGUID, prf: { first: PRF_FIRST } }),
    )

    const err = await expectCreateError(api.createNewWebauthnCredential("@alice"))
    expect(err.kind).toBe("unexpected")
  })

  it("platform class carrying a SECURITY-KEY AAGUID → typed 'unexpected' (contradiction, never slot 'first')", async () => {
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        id: "cred-mix",
        aaguid: YUBIKEY_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST },
      }),
    )

    const err = await expectCreateError(api.createNewWebauthnCredential("@alice"))
    expect(err.kind).toBe("unexpected")
    expect(err.aaguid).toBe(YUBIKEY_AAGUID)
  })
})

describe("PasskeyAPIMobile — combined dispatch (iOS 26.4+) + detect-from-class", () => {
  const ORIGINAL_OS = Platform.OS
  const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    resetAll()
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "26.4"
  })

  afterEach(() => {
    ;(Platform as { OS: string }).OS = ORIGINAL_OS
    ;(Platform as { Version?: unknown }).Version = ORIGINAL_VERSION
  })

  it("mode:'combined' → security-key class (even with a ZERO AAGUID) → slot 'first', chained get FORCES the key", async () => {
    createMock.mockResolvedValue(
      createResult({ id: "cred-yk", aaguid: ZERO_AAGUID, cls: "security-key" }),
    )
    getSecurityKeyMock.mockResolvedValue(getAssertionResult("cred-yk", { first: PRF_FIRST }))

    const result = await api.createNewWebauthnCredential("@alice", { mode: "combined" })

    expect(createMock).toHaveBeenCalledTimes(1) // the combined controller
    expect(result.authenticatorType).toBe("security-key")
    expect(result.prfSlot).toBe("first")
    // The chained PRF assertion is FORCE-dispatched to the detected security key,
    // constrained to the new credential — never a combined or platform get.
    expect(getSecurityKeyMock).toHaveBeenCalledTimes(1)
    expect(getPlatformKeyMock).not.toHaveBeenCalled()
    expect(getMock).not.toHaveBeenCalled()
    expect(getSecurityKeyMock.mock.calls[0][0].allowCredentials).toEqual([
      { type: "public-key", id: "cred-yk" },
    ])
  })

  it("mode:'combined' → platform class (GPM) → pickPrfSlot → 'second'", async () => {
    createMock.mockResolvedValue(
      createResult({ id: "cred-gpm", aaguid: GPM_AAGUID, cls: "platform" }),
    )
    getPlatformKeyMock.mockResolvedValue(
      getAssertionResult("cred-gpm", { first: PRF_FIRST, second: PRF_SECOND }),
    )

    const result = await api.createNewWebauthnCredential("@alice", { mode: "combined" })

    expect(result.authenticatorType).toBe("platform")
    expect(result.prfSlot).toBe("second")
    expect(result.prfOutput).toEqual(PRF_SECOND)
  })

  it("security-key class carrying a NON-YubiKey-5 AAGUID → typed 'unsupported-security-key' (acceptance gate)", async () => {
    createMock.mockResolvedValue(
      createResult({
        id: "cred-bad",
        aaguid: GPM_AAGUID,
        cls: "security-key",
        prf: { first: PRF_FIRST },
      }),
    )

    const err = await expectCreateError(
      api.createNewWebauthnCredential("@alice", { mode: "combined" }),
    )
    expect(err.kind).toBe("unsupported-security-key")
    expect(err.aaguid).toBe(GPM_AAGUID)
    expect(err.credentialId).toBe("cred-bad")
  })

  it("mode:'combined' get dispatches the combined Passkey.get controller (not a forced variant)", async () => {
    getMock.mockResolvedValue(getAssertionResult("cred-x", { first: PRF_FIRST }))

    await api.sign("0x" + "12".repeat(32), "cred-x", { mode: "combined" })

    expect(getMock).toHaveBeenCalledTimes(1)
    expect(getPlatformKeyMock).not.toHaveBeenCalled()
    expect(getSecurityKeyMock).not.toHaveBeenCalled()
  })
})

describe("PasskeyAPIMobile — forced dispatch (gated fallback button)", () => {
  const ORIGINAL_OS = Platform.OS
  const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    resetAll()
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "26.4"
  })

  afterEach(() => {
    ;(Platform as { OS: string }).OS = ORIGINAL_OS
    ;(Platform as { Version?: unknown }).Version = ORIGINAL_VERSION
  })

  it("mode:'security-key' force-dispatches createSecurityKey (cross-platform attachment), slot 'first'", async () => {
    createSecurityKeyMock.mockResolvedValue(
      createResult({
        id: "cred-yk",
        aaguid: YUBIKEY_AAGUID,
        cls: "security-key",
        prf: { first: PRF_FIRST },
      }),
    )

    const result = await api.createNewWebauthnCredential("@alice", { mode: "security-key" })

    expect(createSecurityKeyMock).toHaveBeenCalledTimes(1)
    expect(createMock).not.toHaveBeenCalled()
    expect(createPlatformKeyMock).not.toHaveBeenCalled()
    expect(
      createSecurityKeyMock.mock.calls[0][0].authenticatorSelection.authenticatorAttachment,
    ).toBe("cross-platform")
    expect(result.authenticatorType).toBe("security-key")
    expect(result.prfSlot).toBe("first")
  })

  it("security-key with no PRF at create AND a failed chained assertion → typed 'no-prf' (retryable, not swallowed)", async () => {
    createSecurityKeyMock.mockResolvedValue(
      createResult({ id: "cred-yk", aaguid: YUBIKEY_AAGUID, cls: "security-key" }),
    )
    getSecurityKeyMock.mockRejectedValue(new Error("key removed"))

    const err = await expectCreateError(
      api.createNewWebauthnCredential("@alice", { mode: "security-key" }),
    )
    expect(err.kind).toBe("no-prf")
    expect(err.credentialId).toBe("cred-yk")
  })
})

describe("PasskeyAPIMobile — iOS PRF floors (gate at the create/recover entry points)", () => {
  const ORIGINAL_OS = Platform.OS
  const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version
  let api: PasskeyAPIMobile

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    resetAll()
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

  it("mode:'combined' below 26.4 degrades to the platform-only controller (security key never offered)", async () => {
    setIosVersion("18.4")
    createPlatformKeyMock.mockResolvedValue(
      createResult({ aaguid: ZERO_AAGUID, cls: "platform", prf: { first: PRF_FIRST } }),
    )

    await api.createNewWebauthnCredential("@alice", { mode: "combined" })

    expect(createPlatformKeyMock).toHaveBeenCalledTimes(1)
    expect(createMock).not.toHaveBeenCalled()
    expect(createSecurityKeyMock).not.toHaveBeenCalled()
  })

  it("rotation (requirePlatformPrf:false) is exempt — mints a replacement signer on iOS 17", async () => {
    setIosVersion("17.5")
    createPlatformKeyMock.mockResolvedValue(
      createResult({
        id: "cred-rot",
        aaguid: ZERO_AAGUID,
        cls: "platform",
        prf: { first: PRF_FIRST },
      }),
    )

    const result = await api.createNewWebauthnCredential("@alice", {
      mode: "platform",
      requirePlatformPrf: false,
    })

    expect(createPlatformKeyMock).toHaveBeenCalledTimes(1)
    expect(result.credentialId).toBe("cred-rot")
  })

  it("security-key create on iOS 17 throws the 26.4 floor BEFORE minting — createSecurityKey is never called", async () => {
    setIosVersion("17.5")
    // Security keys have their own, higher floor (iOS 26.4) — they do NOT fall
    // through the platform-18 floor; below 26.4 they fail fast before the key is
    // ever touched.
    await expect(
      api.createNewWebauthnCredential("@alice", { mode: "security-key" }),
    ).rejects.toThrow(/26\.4/)
    expect(createSecurityKeyMock).not.toHaveBeenCalled()
    expect(createPlatformKeyMock).not.toHaveBeenCalled()
  })
})
