// @vitest-environment jsdom
/**
 * The diagnostic snapshot a passkey sheet copies or sends, taken from the real ceremony's own reads
 * of a fake browser answer.
 */
import { APPLE_ICLOUD_AAGUID } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { bytesToBase64Url, bytesToHex, hexToBytes } from "../../src/ceremony/bytes.js"
import { encodeUserHandle } from "../../src/ceremony/userHandle.js"
import {
  BrowserPasskeyCeremony,
  type CeremonyTiming,
  type PasskeyCreateRequest,
} from "../../src/ceremony/passkeyCeremony.js"
import { noPrf } from "../../src/refusals/passkeyErrors.js"
import { parseUserAgent } from "../../src/browser/userAgentInfo.js"
import {
  type PasskeyCapabilities,
  passkeyDiagnosticsFor,
  passkeyDiagnosticsText,
  readPasskeyCapabilities,
} from "../../src/telemetry/passkeyDiagnostics.js"
import {
  type PasskeyCeremonyProps,
  type PasskeyTelemetryOptions,
  createPasskeyTelemetry,
} from "../../src/telemetry/passkeyTelemetryTracker.js"
import { timerClock } from "../support/clock.js"
import { installCredentials } from "../support/extensionWrappers.js"

const IPHONE_27_3 =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1"
/** An iPad, or an iPhone asking for the desktop site, on iOS 27.3: a Mac's string and touch points. */
const IPAD_DESKTOP_27_3 =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15"

const timing: CeremonyTiming = {
  handoffWaitMs: 30,
  teardownWaitMs: 5,
  focusWaitMs: 10,
  pendingRetryDelaysMs: [1],
  requestTimeoutMs: 50,
}

const READ: PasskeyCapabilities = {
  clientCapabilities: { state: "read", value: { hybridTransport: true, conditionalCreate: false } },
  platformAuthenticator: { state: "read", value: true },
}

const CREATE: PasskeyCreateRequest = {
  rpId: "localhost",
  rpName: "zk.money",
  userName: "@alice",
  authenticatorAttachment: "platform",
  hints: ["client-device"],
  prfFirstSalt: new Uint8Array(32).fill(1),
  prfSecondSalt: new Uint8Array(32).fill(2),
}

/** rpIdHash, flags UP UV BE BS AT, counter, the iCloud AAGUID, a 16-byte id and a stand-in key. */
function creationAuthData(): Uint8Array {
  const authData = new Uint8Array(37 + 16 + 2 + 16 + 4)
  authData[32] = 0x01 | 0x04 | 0x08 | 0x10 | 0x40
  authData.set(hexToBytes(APPLE_ICLOUD_AAGUID.replaceAll("-", "")), 37)
  authData[54] = 16
  return authData
}

/** A creation the browser answered: an iCloud Keychain passkey, PRF off, \`rk\` reported. */
function icloudCreation() {
  const spki = new Uint8Array(91)
  spki.set(hexToBytes("3059301306072a8648ce3d020106082a8648ce3d030107034200"))
  spki[26] = 0x04
  return {
    id: "Y3JlZGVudGlhbA",
    authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({ prf: { enabled: false }, credProps: { rk: true } }),
    response: {
      attestationObject: new Uint8Array(0).buffer,
      getAuthenticatorData: () => creationAuthData().buffer,
      getPublicKey: () => spki.buffer,
      getPublicKeyAlgorithm: () => -7,
      getTransports: () => ["internal", "hybrid"],
    },
  }
}

let restore = () => {}
beforeEach(() => vi.spyOn(document, "hasFocus").mockReturnValue(true))
afterEach(() => {
  restore()
  vi.restoreAllMocks()
})

function harness(options: Partial<PasskeyTelemetryOptions> = {}) {
  const sent: PasskeyCeremonyProps[] = []
  const environment = {
    posture: "phone" as const,
    userAgent: parseUserAgent({ userAgent: IPHONE_27_3, maxTouchPoints: 5 }),
    device: { userAgent: IPHONE_27_3, maxTouchPoints: 5 },
  }
  const telemetry = createPasskeyTelemetry({
    send: (props) => void sent.push(props),
    now: timerClock.now,
    environment: () => Promise.resolve(environment),
    syncEnvironment: () => environment,
    platformAuthenticator: () => Promise.resolve("yes"),
    extension: () => "none",
    nativeLock: () => undefined,
    capabilities: () => Promise.resolve(READ),
    reference: () => "ABCD-2345",
    wallClock: () => Date.UTC(2026, 11, 2, 19, 0, 0),
    pageHideTarget: new EventTarget(),
    ...options,
  })
  const ceremony = telemetry.wrap(
    new BrowserPasskeyCeremony(timerClock, timing, telemetry.requestHook),
  )
  return { telemetry, ceremony, sent }
}

/** Lets the capability read and the environment read answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const IPHONE_DEVICE = {
  userAgent: IPHONE_27_3,
  os: "ios",
  osVersion: "27.3",
  browser: "safari",
  browserVersion: "27.3",
  clientHints: false,
  maxTouchPoints: 5,
  posture: "phone",
  isIosDevice: true,
  iosBehindMacUserAgent: false,
}

describe("the diagnostic snapshot of a passkey attempt that did not succeed", () => {
  it("describes a creation the browser refused with NotAllowedError", async () => {
    const refused = new DOMException(
      "The operation either timed out or was not allowed.",
      "NotAllowedError",
    )
    restore = installCredentials({ create: () => Promise.reject(refused), get: vi.fn() })
    const { telemetry, ceremony } = harness()

    const thrown = await telemetry
      .track({ ceremony: "create", flow: "onboarding" }, (own) => own(ceremony).create(CREATE))
      .catch((e: unknown) => e)
    await settle()

    expect(thrown).toBe(refused)
    expect(telemetry.diagnostics(thrown)).toEqual({
      version: 1,
      reference: "ABCD-2345",
      takenAt: "2026-12-02T19:00:00.000Z",
      device: IPHONE_DEVICE,
      attempt: { ceremony: "create", flow: "onboarding" },
      request: {
        kind: "create",
        route: "unknown",
        attachment: "platform",
        residentKey: "required",
        hints: ["client-device"],
        transports: [],
        allowCredentials: 0,
        prf: "both",
      },
      outcome: {
        outcome: "cancelled",
        reason: "prompt_closed",
        error: { name: "NotAllowedError", message: refused.message },
        sameError: true,
      },
      capabilities: READ,
    })
  })

  it("describes a refusal after the answer, from what the ceremony read of it", async () => {
    restore = installCredentials({ create: () => Promise.resolve(icloudCreation()), get: vi.fn() })
    const { telemetry, ceremony, sent } = harness()

    const thrown = await telemetry
      .track({ ceremony: "create", flow: "onboarding" }, async (own) => {
        await own(ceremony).create(CREATE)
        throw noPrf()
      })
      .catch((e: unknown) => e)
    await settle()
    const snapshot = telemetry.diagnostics(thrown)

    expect(snapshot.outcome).toEqual({
      outcome: "refused",
      reason: "no_prf",
      error: { name: "WalletError" },
      refusal: { class: "passkey.noPrf" },
      sameError: true,
    })
    expect(snapshot.request).toMatchObject({ kind: "create", route: "same_device", prf: "both" })
    expect(snapshot.response).toEqual({
      provider: "icloud_keychain",
      aaguid: APPLE_ICLOUD_AAGUID,
      attachment: "platform",
      transports: ["internal", "hybrid"],
      flags: { up: true, uv: true, be: true, bs: true },
      reportedRk: true,
      prf: { enabled: false },
    })
    expect(sent.at(-1)).toMatchObject({
      outcome: "refused",
      reason: "no_prf",
      prf_requested: "both",
      prf_first: "no",
      prf_second: "no",
      os_major: 27,
      os_minor: 3,
      max_touch_points: 5,
    })
  })

  it("reads an iPad on iOS 27.3 behind a Mac's user agent from the live browser", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPAD_DESKTOP_27_3)
    // jsdom has no touch points to spy on.
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true })
    const credentials = installCredentials({
      create: () => Promise.reject(new DOMException("not allowed", "NotAllowedError")),
      get: vi.fn(),
    })
    restore = () => {
      credentials()
      delete (navigator as { maxTouchPoints?: number }).maxTouchPoints
    }
    const { telemetry, ceremony, sent } = harness({
      environment: undefined,
      syncEnvironment: undefined,
    })
    await settle()

    const thrown = await telemetry
      .track({ ceremony: "create" }, (own) => own(ceremony).create(CREATE))
      .catch((e: unknown) => e)

    expect(telemetry.diagnostics(thrown).device).toEqual({
      userAgent: IPAD_DESKTOP_27_3,
      os: "ios",
      osVersion: "27.3",
      browser: "safari",
      browserVersion: "27.3",
      clientHints: false,
      maxTouchPoints: 5,
      posture: "phone",
      isIosDevice: true,
      iosBehindMacUserAgent: true,
    })
    expect(sent.at(-1)).toMatchObject({
      device_class: "phone",
      os: "ios",
      os_major: 27,
      os_minor: 3,
      max_touch_points: 5,
    })
  })

  it("names a sheet's own error beside the latest attempt, under one reference", async () => {
    restore = installCredentials({
      create: () => Promise.reject(new DOMException("not allowed", "NotAllowedError")),
      get: vi.fn(),
    })
    let capabilities = (_: PasskeyCapabilities) => {}
    const references = ["FIRST-REF", "OTHER-REF"]
    const { telemetry, ceremony } = harness({
      capabilities: () => new Promise((resolve) => (capabilities = resolve)),
      reference: () => references.shift()!,
    })
    await telemetry
      .track({ ceremony: "sign_in", flow: "enter" }, (own) => own(ceremony).create(CREATE))
      .catch((e: unknown) => e)
    const sheetError = { code: "passkey.noWallet", cause: new WalletError("passkey.noWallet") }

    const before = telemetry.diagnostics(sheetError)
    capabilities(READ)
    await settle()
    const after = telemetry.diagnostics(sheetError)

    expect(before.capabilities.platformAuthenticator).toEqual({ state: "pending" })
    expect(after.reference).toBe(before.reference)
    expect(after.capabilities).toEqual(READ)
    expect(after.attempt).toEqual({ ceremony: "sign_in", flow: "enter" })
    expect(after.outcome).toEqual({
      outcome: "refused",
      reason: "no_wallet_for_passkey",
      error: { name: "WalletError" },
      refusal: { class: "passkey.noWallet" },
      sameError: false,
    })
  })

  it("prints one line per field, the reference first", () => {
    const { telemetry } = harness()
    const snapshot = telemetry.diagnostics(new Error("x"))
    const lines = passkeyDiagnosticsText(snapshot).split("\n")
    const field = (path: string, value: unknown) => [path, String(value)].join(": ")
    expect(lines[1]).toBe(field("reference", snapshot.reference))
    expect(lines).toContain(field("device.osVersion", snapshot.device.osVersion))
    expect(lines.filter((line) => line.endsWith(field("", undefined)))).toEqual([])
  })
})

describe("what a snapshot never holds", () => {
  /** Bytes that look like real output: every byte distinct, so any slice of an encoding is found. */
  const secret = (seed: number, length = 32) =>
    Uint8Array.from({ length }, (_, i) => (seed * 31 + i * 7 + 11) & 0xff)
  const PRF_FIRST = secret(1)
  const PRF_SECOND = secret(2)
  const SIGNATURE = secret(3, 64)
  const RAW_ID = secret(4, 16)
  const SALT_FIRST = secret(5)
  const SALT_SECOND = secret(6)
  const CHALLENGE = secret(7)
  const USER_HANDLE = encodeUserHandle("alice")

  /** Every way a value could carry the bytes: hex, base64url, base64 and a run of its numbers. */
  const forms = (bytes: Uint8Array) => {
    const base64 = btoa(String.fromCharCode(...bytes))
    return [
      bytesToHex(bytes),
      bytesToBase64Url(bytes).slice(0, 16),
      base64.slice(0, 16),
      Array.from(bytes.slice(0, 6)).join(","),
    ]
  }
  const SECRETS = { PRF_FIRST, PRF_SECOND, SIGNATURE, RAW_ID, SALT_FIRST, SALT_SECOND, CHALLENGE }

  /** Fails on any typed array or buffer, and on any string holding one of the secrets' forms. */
  function expectClean(value: unknown, where: string): void {
    const text = typeof value === "string" ? value : JSON.stringify(value)
    for (const [name, bytes] of Object.entries(SECRETS)) {
      for (const form of forms(bytes)) expect(text, `${where}: ${name}`).not.toContain(form)
    }
    expect(text, `${where}: the user handle`).not.toContain("alice")
    const walk = (node: unknown) => {
      expect(ArrayBuffer.isView(node) || node instanceof ArrayBuffer, where).toBe(false)
      if (typeof node === "object" && node !== null) Object.values(node).forEach(walk)
    }
    if (typeof value !== "string") walk(value)
  }

  it("keeps a sign-in's PRF output, signature, user handle, ids and salts out of the snapshot, its text and its event", async () => {
    restore = installCredentials({
      create: vi.fn(),
      get: () =>
        Promise.resolve({
          id: bytesToBase64Url(RAW_ID),
          rawId: RAW_ID.buffer,
          authenticatorAttachment: "cross-platform",
          getClientExtensionResults: () => ({
            prf: { results: { first: PRF_FIRST.buffer, second: PRF_SECOND.buffer } },
          }),
          response: {
            signature: SIGNATURE.buffer,
            authenticatorData: Uint8Array.from({ length: 37 }, (_, i) => (i === 32 ? 0x05 : 0))
              .buffer,
            clientDataJSON: new TextEncoder().encode(
              JSON.stringify({ challenge: bytesToBase64Url(CHALLENGE) }),
            ).buffer,
            userHandle: USER_HANDLE.buffer,
          },
        }),
    })
    const { telemetry, ceremony, sent } = harness()

    const thrown = await telemetry
      .track({ ceremony: "sign_in", flow: "enter" }, async (own) => {
        await own(ceremony).assert({
          rpId: "localhost",
          challenge: CHALLENGE,
          credentialIds: [bytesToBase64Url(RAW_ID)],
          transports: ["usb"],
          prfFirstSalt: SALT_FIRST,
          prfSecondSalt: SALT_SECOND,
        })
        throw noPrf()
      })
      .catch((e: unknown) => e)
    await settle()
    const snapshot = telemetry.diagnostics(thrown)

    expect(snapshot.response?.prf).toEqual({ first: 32, second: 32 })
    expect(snapshot.request).toMatchObject({ allowCredentials: 1, prf: "both" })
    expectClean(snapshot, "snapshot")
    expectClean(passkeyDiagnosticsText(snapshot), "copied text")
    expectClean(sent, "passkey_ceremony")
  })
})

describe("readPasskeyCapabilities", () => {
  const statics = window.PublicKeyCredential as unknown as Record<string, unknown>
  afterEach(() => {
    delete statics.getClientCapabilities
    delete statics.isUserVerifyingPlatformAuthenticatorAvailable
  })

  it("bounds a read that never answers and keeps only boolean capabilities", async () => {
    statics.getClientCapabilities = () =>
      Promise.resolve({ "hybridTransport": true, "extension:prf": true, "bad": "yes" })
    statics.isUserVerifyingPlatformAuthenticatorAvailable = () => new Promise(() => {})

    expect(await readPasskeyCapabilities(timerClock.wait, 10)).toEqual({
      clientCapabilities: {
        state: "read",
        value: { "hybridTransport": true, "extension:prf": true },
      },
      platformAuthenticator: { state: "timeout" },
    })
  })

  it("says absent where the browser has no such method, and failed where it throws", async () => {
    statics.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.reject(new Error("no"))

    expect(await readPasskeyCapabilities(timerClock.wait, 10)).toEqual({
      clientCapabilities: { state: "absent" },
      platformAuthenticator: { state: "failed" },
    })
  })
})

describe("the values a snapshot holds", () => {
  const snapshotOf = (userAgent: string, error: unknown, transports?: string[]) =>
    passkeyDiagnosticsFor({
      reference: "ABCD-2345",
      takenAt: Date.UTC(2026, 11, 2),
      environment: {
        posture: "laptop",
        userAgent: parseUserAgent({ userAgent }),
        device: { userAgent, maxTouchPoints: 0 },
      },
      call: {
        kind: "assert",
        route: "same_device",
        request: { rpId: "zk.money", challenge: new Uint8Array(32), transports },
        evidence: { transports },
      },
      error,
      classification: { outcome: "refused", reason: "no_prf" },
      sameError: true,
      capabilities: {
        clientCapabilities: { state: "absent" },
        platformAuthenticator: { state: "absent" },
      },
    })

  it("keeps the first 512 characters of a longer user agent", () => {
    const userAgent = `${IPHONE_27_3} ${"Extension/1.0 ".repeat(50)}`
    expect(snapshotOf(userAgent, undefined).device.userAgent).toBe(userAgent.slice(0, 512))
  })

  it("names an error and a refusal in letters, digits and :.+-_ only, and drops a name with none", () => {
    const named = (name: string) => Object.assign(new Error("refused"), { name })
    expect(snapshotOf(IPHONE_27_3, named("Passkey Error!")).outcome).toMatchObject({
      error: { name: "Passkey_Error_" },
      refusal: { class: "Passkey_Error_" },
    })
    const unnamed = snapshotOf(IPHONE_27_3, named("")).outcome
    expect(unnamed).not.toHaveProperty("error")
    expect(unnamed).not.toHaveProperty("refusal")
  })

  it("keeps up to 8 transports, each named as a label", () => {
    const transports = ["smart card", "", ...Array.from({ length: 9 }, (_, i) => `t${i}`)]
    const { request, response } = snapshotOf(IPHONE_27_3, undefined, transports)
    const kept = ["smart_card", "t0", "t1", "t2", "t3", "t4", "t5", "t6"]
    expect(request?.transports).toEqual(kept)
    expect(response?.transports).toEqual(kept)
  })

  it("keeps a touch point count of up to 255 and drops a larger one", () => {
    const touches = (maxTouchPoints: number) =>
      passkeyDiagnosticsFor({
        reference: "ABCD-2345",
        takenAt: 0,
        environment: {
          posture: "laptop",
          userAgent: parseUserAgent({ userAgent: IPHONE_27_3 }),
          device: { userAgent: IPHONE_27_3, maxTouchPoints },
        },
        sameError: false,
        capabilities: {
          clientCapabilities: { state: "absent" },
          platformAuthenticator: { state: "absent" },
        },
      }).device
    expect(touches(255).maxTouchPoints).toBe(255)
    expect(touches(256)).not.toHaveProperty("maxTouchPoints")
  })

  it("keeps a version of up to four parts of up to six digits, and says unknown for any other", () => {
    const chromeOs = (version: string) =>
      snapshotOf(
        `Mozilla/5.0 (X11; CrOS x86_64 ${version}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.235 Safari/537.36`,
        undefined,
      ).device.osVersion
    expect(chromeOs("14541.0.0")).toBe("14541.0.0")
    expect(chromeOs("1.2.3.4.5")).toBe("1.2.3.4")
    expect(chromeOs("1234567.0")).toBe("unknown")
  })
})
