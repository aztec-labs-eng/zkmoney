/**
 * Backup passkey reporters: one row per add attempt and per sign-in, through the consent-gated
 * events path, kept apart from the wallet's passkey tracker.
 */
import { APPLE_ICLOUD_AAGUID, YUBIKEY_5_USB_A_AAGUID } from "@obsidion/core/constants"
import { BACKUP_FUNDING_OUTCOMES, BACKUP_ROTATION_PHASES } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { FORWARDED_PROPS } from "../../backend/zkmoney-api/src/routes/events"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "./support/fakePasskeyCeremony"

vi.setConfig({ testTimeout: 30_000 })

const API = "http://api.test"
const WINDOWS_HELLO = "08987058-cadc-4b81-b6e1-30de50dcbe96"
const UNLISTED = "abcdef12-3456-4789-abcd-ef1234567890"

let fetchSpy: MockInstance<typeof fetch>

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv("VITE_ZKMONEY_API_URL", API)
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
})

afterEach(() => {
  fetchSpy.mockRestore()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Fresh modules, with the consent answer given; the policy package from the same registry. */
async function load(consent = true) {
  const analytics = await import("../src/lib/analytics")
  analytics.bindAnalyticsConsent(() => consent)
  return {
    telemetry: await import("../src/lib/backupPasskeyTelemetry"),
    policy: await import("@obsidion/passkey-web"),
    tracker: (await import("../src/lib/passkeyTelemetry")).passkeyTelemetry,
  }
}

const posted = (event: string) =>
  fetchSpy.mock.calls
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }))
    .filter(({ body }) => body.event === event)

/** The props of every row of `event`, without the viewport every usage event carries. */
const rows = (event: string) =>
  posted(event).map(({ body }) => {
    const { viewport: _viewport, ...props } = body.props
    return props
  })

const key = (over: FakeCeremonyOptions = {}): FakeCeremonyOptions => ({
  route: "cross-device",
  manager: "security-key",
  transports: ["usb"],
  backupEligible: false,
  aaguid: YUBIKEY_5_USB_A_AAGUID,
  ...over,
})

type Loaded = Awaited<ReturnType<typeof load>>

/** One add through the driver on `fake`, with `after` standing in for the rest of the add step. */
function add(loaded: Loaded, fake: FakeCeremonyOptions | FakePasskeyCeremony, after?: () => void) {
  const ceremony = fake instanceof FakePasskeyCeremony ? fake : new FakePasskeyCeremony(fake)
  return loaded.telemetry.trackBackupPasskeyAdd(async (_browser, observe) => {
    const made = await loaded.policy.runBackupPasskeyCreation(ceremony, {
      posture: "laptop",
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      challengeForChained: () => new Uint8Array(32),
      observe,
    })
    after?.()
    return made
  })
}

describe("trackBackupPasskeyAdd", () => {
  it("reports a finished add once, with the passkey's facts and no id", async () => {
    const loaded = await load()
    await add(loaded, { route: "local", aaguid: APPLE_ICLOUD_AAGUID })
    expect(rows("backup_passkey_add")).toEqual([
      {
        outcome: "succeeded",
        provider: "icloud_keychain",
        device_bound: false,
        prf_at_create: true,
      },
    ])
    const [{ url, body }] = posted("backup_passkey_add")
    expect(url).toBe(`${API}/events`)
    expect(body).toMatchObject({ platform: "web", session_id: expect.any(String) })
  })

  it("reports a refusal with the passkey that was refused and why", async () => {
    const loaded = await load()
    const error = await add(loaded, { route: "local", aaguid: WINDOWS_HELLO }).catch((e) => e)
    expect(error).toBeInstanceOf(loaded.policy.BackupPasskeyRefusedError)
    expect(rows("backup_passkey_add")).toEqual([
      {
        outcome: "refused",
        provider: "windows_hello",
        device_bound: false,
        prf_at_create: true,
        reason: "provider",
      },
    ])
  })

  it("reports a dismissed second prompt as cancelled, with the key's facts", async () => {
    const loaded = await load()
    const ceremony = new FakePasskeyCeremony(key({ prfAtCreate: false }))
    ceremony.opts.assertOverride = () => {
      throw new DOMException("Dismissed", "NotAllowedError")
    }
    await expect(add(loaded, ceremony)).rejects.toThrow("Dismissed")
    expect(rows("backup_passkey_add")).toEqual([
      { outcome: "cancelled", provider: "yubikey", device_bound: true, prf_at_create: false },
    ])
  })

  it("reports a failure after the passkey was made with that passkey's facts", async () => {
    const loaded = await load()
    await expect(
      add(loaded, { route: "local", aaguid: APPLE_ICLOUD_AAGUID }, () => {
        throw new Error("envelope write failed")
      }),
    ).rejects.toThrow("envelope write failed")
    expect(rows("backup_passkey_add")).toEqual([
      { outcome: "failed", provider: "icloud_keychain", device_bound: false, prf_at_create: true },
    ])
  })

  it("reports a failure before any passkey was made with no facts", async () => {
    const { telemetry } = await load()
    await expect(
      telemetry.trackBackupPasskeyAdd(async () => {
        throw new Error("no challenge")
      }),
    ).rejects.toThrow("no challenge")
    expect(rows("backup_passkey_add")).toEqual([{ outcome: "failed", provider: "unknown" }])
  })

  it("rethrows an error whose name throws when read, and reports it as failed", async () => {
    const { telemetry } = await load()
    const hostile = {
      get name(): string {
        throw new Error("getter")
      },
    }
    const error = await telemetry
      .trackBackupPasskeyAdd(() => Promise.reject(hostile))
      .catch((e: unknown) => e)
    expect(error).toBe(hostile)
    expect(rows("backup_passkey_add")).toEqual([{ outcome: "failed", provider: "unknown" }])
  })

  it("names an unlisted key by its id, lowercased", async () => {
    const loaded = await load()
    await add(loaded, key({ aaguid: UNLISTED.toUpperCase() }))
    expect(rows("backup_passkey_add")).toEqual([
      {
        outcome: "succeeded",
        provider: "other",
        device_bound: true,
        prf_at_create: true,
        aaguid: UNLISTED,
      },
    ])
  })

  it("sends nothing without consent", async () => {
    const loaded = await load(false)
    await add(loaded, { route: "local", aaguid: APPLE_ICLOUD_AAGUID })
    await loaded.telemetry.reportBackupPasskeySignIn("succeeded")
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("reportBackupPasskeySignIn", () => {
  it("reports the provider this browser recorded, or unknown, and never a PRF-at-create fact", async () => {
    const { telemetry, policy } = await load()
    telemetry.reportBackupPasskeySignIn(
      "succeeded",
      policy.backupSignInFacts({ backupEligible: false }),
    )
    telemetry.reportBackupPasskeySignIn(
      "failed",
      policy.backupSignInFacts({ backupEligible: true }, { aaguid: APPLE_ICLOUD_AAGUID }),
    )
    telemetry.reportBackupPasskeySignIn("cancelled")
    expect(rows("backup_passkey_sign_in")).toEqual([
      { outcome: "succeeded", provider: "unknown", device_bound: true },
      { outcome: "failed", provider: "icloud_keychain", device_bound: false },
      { outcome: "cancelled", provider: "unknown" },
    ])
  })

  it("carries the id only for an other provider whose id is itself unlisted", async () => {
    const { telemetry } = await load()
    telemetry.reportBackupPasskeySignIn("succeeded", {
      provider: "other",
      aaguid: UNLISTED.toUpperCase(),
    })
    telemetry.reportBackupPasskeySignIn("succeeded", {
      provider: "other",
      aaguid: APPLE_ICLOUD_AAGUID,
    })
    telemetry.reportBackupPasskeySignIn("succeeded", {
      provider: "icloud_keychain",
      aaguid: UNLISTED,
    })
    telemetry.reportBackupPasskeySignIn("succeeded", { provider: "not_reported", aaguid: UNLISTED })
    telemetry.reportBackupPasskeySignIn("succeeded", { provider: "unknown", aaguid: UNLISTED })
    const ids = rows("backup_passkey_sign_in").map((row) => row.aaguid)
    expect(ids).toEqual([UNLISTED, undefined, undefined, undefined, undefined])
  })
})

describe("noteBackupSignIn", () => {
  it("reports the sign-in's outcome with the passkey's facts and nothing else", async () => {
    await load()
    const { noteBackupSignIn } = await import("../src/features/onboarding/backupSignIn")
    noteBackupSignIn("succeeded", { backupEligible: false, aaguid: APPLE_ICLOUD_AAGUID })
    noteBackupSignIn("failed", {})
    expect(rows("backup_passkey_sign_in")).toEqual([
      { outcome: "succeeded", provider: "icloud_keychain", device_bound: true },
      { outcome: "failed", provider: "unknown" },
    ])
  })
})

describe("backupPasskeyOutcomeFor", () => {
  it("reads a closed prompt as cancelled, a policy refusal as refused, and anything else as failed", async () => {
    const { telemetry, policy } = await load()
    expect(telemetry.backupPasskeyOutcomeFor(new DOMException("x", "NotAllowedError"))).toBe(
      "cancelled",
    )
    expect(telemetry.backupPasskeyOutcomeFor(new DOMException("x", "AbortError"))).toBe("cancelled")
    expect(telemetry.backupPasskeyOutcomeFor(new policy.BackupPasskeyRefusedError("no-prf"))).toBe(
      "refused",
    )
    expect(telemetry.backupPasskeyOutcomeFor(new Error("x"))).toBe("failed")
    expect(telemetry.backupPasskeyOutcomeFor("x")).toBe("failed")
  })
})

describe("the backup ceremony", () => {
  /** A platform passkey with both PRF slots, as the browser hands it back. */
  async function browserCredential() {
    const { publicKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign"],
    )
    const spki = await crypto.subtle.exportKey("spki", publicKey)
    const authData = new Uint8Array(37)
    authData[32] = 0x1d
    return {
      id: "cred-1",
      authenticatorAttachment: "platform",
      getClientExtensionResults: () => ({
        prf: { results: { first: new Uint8Array(32).fill(1), second: new Uint8Array(32).fill(2) } },
      }),
      response: {
        attestationObject: new ArrayBuffer(0),
        getAuthenticatorData: () => authData.buffer,
        getPublicKey: () => spki,
        getPublicKeyAlgorithm: () => -7,
        getTransports: () => ["internal"],
      },
    }
  }

  it("is heard by no passkey tracker, even with an attempt open", async () => {
    const loaded = await load()
    const create = vi.fn(async () => browserCredential())
    Object.defineProperty(navigator, "credentials", {
      value: { create, get: vi.fn() },
      configurable: true,
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)

    const addOn = (ceremony?: import("@obsidion/passkey-web").PasskeyCeremony) =>
      loaded.tracker.track({ ceremony: "create", flow: "onboarding" }, () =>
        loaded.telemetry.trackBackupPasskeyAdd((own, observe) =>
          loaded.policy.runBackupPasskeyCreation(ceremony ?? own, {
            posture: "laptop",
            rpId: "localhost",
            rpName: "zk.money",
            userName: "@alice",
            challengeForChained: () => new Uint8Array(32),
            observe,
          }),
        ),
      )

    await addOn()
    expect(create).toHaveBeenCalledOnce()
    // An attempt that heard no request sends nothing, so no passkey_ceremony row on any channel.
    expect(posted("passkey_ceremony")).toEqual([])
    // The backup's own row takes the consent-gated channel, not the signup one.
    expect(posted("backup_passkey_add").map(({ body }) => body)).toEqual([
      expect.objectContaining({ platform: "web", session_id: expect.any(String) }),
    ])

    // The same add on the wallet's tracked ceremony is heard, on the signup channel.
    fetchSpy.mockClear()
    const { BrowserPasskeyCeremony, DEFAULT_CEREMONY_TIMING } = loaded.policy
    await addOn(
      loaded.tracker.wrap(
        new BrowserPasskeyCeremony(DEFAULT_CEREMONY_TIMING, loaded.tracker.requestHook),
      ),
    )
    expect(posted("passkey_ceremony").map(({ body }) => body)).toEqual([
      expect.objectContaining({
        platform: "web-signup",
        props: expect.objectContaining({ credential_created: "yes" }),
      }),
    ])
  })

  it("names the provider of a saved passkey whose response it could not decode", async () => {
    const loaded = await load()
    const credential = await browserCredential()
    // Attested data with the id and no key, under flags that say backed up; the browser says RS256.
    const authData = new Uint8Array(55)
    authData[32] = 0x5d
    authData.set(loaded.policy.hexToBytes(APPLE_ICLOUD_AAGUID.replaceAll("-", "")), 37)
    const create = vi.fn(async () => ({
      ...credential,
      response: {
        ...credential.response,
        getAuthenticatorData: () => authData.buffer,
        getPublicKey: () => null,
        getPublicKeyAlgorithm: () => -257,
      },
    }))
    Object.defineProperty(navigator, "credentials", {
      value: { create, get: vi.fn() },
      configurable: true,
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)

    await expect(
      loaded.telemetry.trackBackupPasskeyAdd((ceremony, observe) =>
        loaded.policy.runBackupPasskeyCreation(ceremony, {
          posture: "laptop",
          rpId: "localhost",
          rpName: "zk.money",
          userName: "@alice",
          challengeForChained: () => new Uint8Array(32),
          observe,
        }),
      ),
    ).rejects.toThrow("not ES256")
    expect(rows("backup_passkey_add")).toEqual([
      { outcome: "failed", provider: "icloud_keychain", device_bound: false },
    ])
  })
})

describe("reportBackupRotationUnreadable", () => {
  it("reports the row's phase and latest funding outcome, behind consent", async () => {
    const { telemetry } = await load()
    telemetry.reportBackupRotationUnreadable({ phase: "funded", outcome: "mined" })
    expect(rows("backup_rotation_unreadable")).toEqual([{ phase: "funded", outcome: "mined" }])

    fetchSpy.mockClear()
    const refused = await load(false)
    refused.telemetry.reportBackupRotationUnreadable({ phase: "unknown", outcome: "none" })
    expect(posted("backup_rotation_unreadable")).toEqual([])
  })
})

describe("values", () => {
  const enumValues = (key: string) => {
    const spec = FORWARDED_PROPS[key]
    return spec?.kind === "enum" ? spec.values : new Set<string>()
  }

  it("sends only values the export keeps", async () => {
    const { telemetry, policy } = await load()
    for (const outcome of telemetry.BACKUP_PASSKEY_OUTCOMES) {
      expect(enumValues("outcome").has(outcome), outcome).toBe(true)
    }
    for (const provider of policy.PASSKEY_PROVIDERS) {
      expect(enumValues("provider").has(provider), provider).toBe(true)
    }
    for (const reason of policy.BACKUP_REFUSAL_KINDS) {
      expect(enumValues("reason").has(reason), reason).toBe(true)
    }
    for (const phase of [...BACKUP_ROTATION_PHASES, "unknown"]) {
      expect(enumValues("phase").has(phase), phase).toBe(true)
    }
    for (const outcome of [...BACKUP_FUNDING_OUTCOMES, "none", "unknown"]) {
      expect(enumValues("outcome").has(outcome), outcome).toBe(true)
    }
    expect(FORWARDED_PROPS.device_bound).toEqual({ kind: "bool" })
    expect(FORWARDED_PROPS.prf_at_create).toEqual({ kind: "bool" })
  })
})
