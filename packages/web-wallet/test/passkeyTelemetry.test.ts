/**
 * The wallet's passkey tracker: what it sends through the consent-gated events path, how it reads
 * the wallet's own errors, and which proving flow a signature is reported under.
 */
import type { PasskeyRequestHook } from "@obsidion/passkey-web"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"

vi.setConfig({ testTimeout: 30_000 })

const API = "http://api.test"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const CREATE = {
  rpId: "localhost",
  rpName: "test",
  userName: "@alice",
  prfFirstSalt: new Uint8Array(32),
}
const ASSERT = { rpId: "localhost", challenge: new Uint8Array(32) }

let fetchSpy: MockInstance<typeof fetch>

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv("VITE_ZKMONEY_API_URL", API)
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
})

afterEach(() => {
  fetchSpy.mockRestore()
  vi.unstubAllEnvs()
})

/** Fresh modules, with the consent answer given. */
async function load(consent = true) {
  const analytics = await import("../src/lib/analytics")
  analytics.bindAnalyticsConsent(() => consent)
  return import("../src/lib/passkeyTelemetry")
}

/** Every `passkey_ceremony` body posted so far. */
const posted = () =>
  fetchSpy.mock.calls
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }))
    .filter(({ body }) => body.event === "passkey_ceremony")
const props = () => posted().map(({ body }) => body.props)

/** A fake authenticator the tracker hears, holding one credential made outside any attempt. */
async function authenticator(hook: PasskeyRequestHook) {
  const inner = new FakePasskeyCeremony({ onRequest: hook })
  const created = await inner.create(CREATE)
  return { inner, created }
}

describe("sending", () => {
  it("sends one attempt through the events path once analytics is allowed", async () => {
    const { passkeyTelemetry } = await load(true)
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    const ceremony = passkeyTelemetry.wrap(inner)
    await passkeyTelemetry.track({ ceremony: "sign_in", flow: "enter" }, () =>
      ceremony.assert(ASSERT),
    )

    expect(posted()).toHaveLength(1)
    const [{ url, body }] = posted()
    expect(url).toBe(`${API}/events`)
    expect(body).toMatchObject({ platform: "web", session_id: expect.stringMatching(UUID) })
    expect(body.props).toMatchObject({
      ceremony: "sign_in",
      flow: "enter",
      outcome: "succeeded",
      prompts: "1",
      attempt: "1",
    })
  })

  it("sends nothing without consent", async () => {
    const { passkeyTelemetry } = await load(false)
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    const ceremony = passkeyTelemetry.wrap(inner)
    await passkeyTelemetry.track({ ceremony: "sign_in", flow: "enter" }, () =>
      ceremony.assert(ASSERT),
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it.each(["onboarding", "handoff"] as const)(
    "sends a %s result with no id, no viewport and no cookie, whatever the consent answer is",
    async (flow) => {
      for (const consent of [true, false]) {
        fetchSpy.mockClear()
        const { passkeyTelemetry } = await load(consent)
        const { inner } = await authenticator(passkeyTelemetry.requestHook)
        const ceremony = passkeyTelemetry.wrap(inner)
        await passkeyTelemetry.track({ ceremony: "create", flow }, () => ceremony.create(CREATE))

        expect(posted()).toHaveLength(1)
        const [{ url, body }] = posted()
        expect(url).toBe(`${API}/events`)
        expect(body).toEqual({
          event: "passkey_ceremony",
          platform: "web-signup",
          app_version: "dev",
          props: expect.objectContaining({ ceremony: "create", flow, outcome: "succeeded" }),
        })
        expect(body.props).not.toHaveProperty("viewport")
        const [, init] = fetchSpy.mock.calls.find(([, i]) =>
          String(i?.body).includes("passkey_ceremony"),
        )!
        expect(init?.credentials).toBe("omit")
      }
    },
  )

  it("keeps every other flow on the consent-gated path with its id", async () => {
    const { passkeyTelemetry } = await load(true)
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    const ceremony = passkeyTelemetry.wrap(inner)
    for (const flow of ["enter", "unlock", "deposit"] as const) {
      await passkeyTelemetry.track({ ceremony: "sign_in", flow }, () => ceremony.assert(ASSERT))
    }
    expect(posted().map(({ body }) => body.platform)).toEqual(["web", "web", "web"])
    for (const { body } of posted()) expect(body.session_id).toMatch(UUID)
  })
})

describe("the wallet's own errors", () => {
  it("reads each by its name, and rethrows it unchanged", async () => {
    const { passkeyTelemetry } = await load()
    const { StoredAddressMismatchError } = await import("@obsidion/front-core")
    const { PasskeyMismatchError } = await import("../src/features/onboarding/oxideOnboarding")
    const { HintedKeyMismatchError } = await import("../src/platform/auth/WebAlphaAuthService")
    const { SignerKeyMismatchError } = await import("../src/platform/auth/webauthnSigning")
    const { NoPasskeySessionError, SessionChangedError } = await import(
      "../src/platform/auth/sessionErrors"
    )
    const { GateCancelledError } = await import("../src/features/identity/ceremonyGate")
    const tagged = (verdict: string) => Object.assign(new StoredAddressMismatchError(), { verdict })
    const cases: [Error, string, string][] = [
      [new PasskeyMismatchError(), "refused", "passkey_mismatch"],
      [new HintedKeyMismatchError(), "refused", "passkey_mismatch"],
      [new StoredAddressMismatchError(), "refused", "passkey_mismatch"],
      [tagged("not-reproduced"), "refused", "passkey_mismatch"],
      // Only the certain verdict takes its own reason.
      [tagged("wrong-key"), "refused", "local_copy_wrong_key"],
      [new SignerKeyMismatchError(), "failed", "signer_mismatch"],
      [new NoPasskeySessionError(), "failed", "session_lost"],
      [new SessionChangedError(), "failed", "session_lost"],
      [new GateCancelledError(), "cancelled", "in_app_cancel"],
    ]
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    const ceremony = passkeyTelemetry.wrap(inner)
    for (const [error] of cases) {
      const run = passkeyTelemetry.track({ ceremony: "unlock", flow: "unlock" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      })
      await expect(run).rejects.toBe(error)
    }
    expect(props()).toEqual(
      cases.map(([, outcome, reason]) =>
        expect.objectContaining({ outcome, reason, prompts: "1" }),
      ),
    )
  })

  it("reads the recovery's answer from a passkey it did not ask for as a mismatch", async () => {
    const { passkeyTelemetry } = await load()
    const { WebAlphaAuthService } = await import("../src/platform/auth/WebAlphaAuthService")
    const { UNASKED_PASSKEY_MESSAGE } = await import("../src/platform/auth/unaskedPasskey")
    const fake = new FakePasskeyCeremony({
      route: "cross-device",
      onRequest: passkeyTelemetry.requestHook,
    })
    const storage = new MemoryStorage()
    const service = (ceremony: typeof fake | ReturnType<typeof passkeyTelemetry.wrap>) =>
      new WebAlphaAuthService({ storage, rpId: "localhost", ceremony, posture: () => "laptop" })
    // Set up on the bare fake, so nothing of it is counted.
    const setup = service(fake)
    const created = await setup.createPasskey("@alice")
    await setup.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: created.prfSlot,
      isMskRoot: true,
      transports: created.transports,
    })
    const other = await fake.create({ ...CREATE, userName: "@bob" })
    fake.opts.assertOverride = () => other.credentialId

    const failure = await passkeyTelemetry
      .track({ ceremony: "sign_in", flow: "enter" }, () =>
        service(passkeyTelemetry.wrap(fake)).beginRecovery(created.credentialId),
      )
      .catch((error: unknown) => error)

    expect((failure as Error).message).toBe(UNASKED_PASSKEY_MESSAGE)
    expect(props()).toEqual([
      expect.objectContaining({ outcome: "refused", reason: "passkey_mismatch", prompts: "1" }),
    ])
  })

  it("counts a sign-in's second request in the same attempt", async () => {
    const { passkeyTelemetry } = await load()
    const { WebAlphaAuthService } = await import("../src/platform/auth/WebAlphaAuthService")
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    inner.opts.route = "cross-device"
    // A browser with no record of the passkey: its key is settled by a second assertion.
    const service = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony: passkeyTelemetry.wrap(inner),
      posture: () => "laptop",
    })
    await passkeyTelemetry.track({ ceremony: "sign_in", flow: "enter" }, () =>
      service.recoverPasskey({ discover: true }),
    )
    expect(inner.asserts).toHaveLength(2)
    expect(props()).toEqual([
      expect.objectContaining({ ceremony: "sign_in", outcome: "succeeded", prompts: "2+" }),
    ])
  })
})

describe("a passkey copy that looks diverged", () => {
  const CHROME_MAC =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
  const CHROME_WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
  const SAFARI_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
  const NO_WALLET = { outcome: "refused", reason: "no_wallet_for_passkey" } as const

  /** Every body posted so far, whatever its event. */
  const everyPost = () =>
    fetchSpy.mock.calls.map(([url, init]) => ({
      url: String(url),
      credentials: init?.credentials,
      body: JSON.parse(String(init?.body)),
    }))
  const divergences = () => everyPost().filter(({ body }) => body.event === "passkey_divergence")

  /** A fresh tracker in a browser with this user agent. */
  const on = async (userAgent: string, consent: boolean) => {
    Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true })
    const { passkeyTelemetry } = await load(consent)
    const { inner } = await authenticator(passkeyTelemetry.requestHook)
    return { passkeyTelemetry, inner, ceremony: passkeyTelemetry.wrap(inner) }
  }
  const wrongKey = async () => {
    const { StoredAddressMismatchError } = await import("@obsidion/front-core")
    return Object.assign(new StoredAddressMismatchError(), { verdict: "wrong-key" })
  }

  afterEach(() => {
    delete (navigator as { userAgent?: string }).userAgent
    delete (navigator as { userAgentData?: unknown }).userAgentData
    delete (navigator as { credentials?: unknown }).credentials
  })

  it("sends the certain wrong key with no id and no cookie, even without consent", async () => {
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, false)
    const error = await wrongKey()
    await expect(
      passkeyTelemetry.track({ ceremony: "unlock", flow: "unlock" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      }),
    ).rejects.toBe(error)

    // Only the diagnostic leaves: the attempt's own row waits on a consent that was not given.
    expect(everyPost()).toEqual([
      {
        url: `${API}/events`,
        credentials: "omit",
        body: {
          event: "passkey_divergence",
          session_id: null,
          platform: "web-signup",
          app_version: "dev",
          props: {
            reason: "local_copy_wrong_key",
            ceremony: "unlock",
            os: "macos",
            browser: "chrome",
          },
        },
      },
    ])
  })

  it("sends it beside the attempt's own row once analytics is allowed", async () => {
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, true)
    const error = await wrongKey()
    await passkeyTelemetry
      .track({ ceremony: "sign_in", flow: "enter" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      })
      .catch(() => {})
    expect(everyPost().map(({ body }) => [body.event, body.platform, body.session_id])).toEqual([
      ["passkey_ceremony", "web", expect.stringMatching(UUID)],
      ["passkey_divergence", "web-signup", null],
    ])
    expect(props()).toEqual([expect.objectContaining({ reason: "local_copy_wrong_key" })])
  })

  it.each(["enter", "handoff"] as const)(
    "sends a Mac's own copy finding no wallet on a %s sign-in as the likely case",
    async (flow) => {
      const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, false)
      await passkeyTelemetry.track(
        { ceremony: "sign_in", flow },
        () => ceremony.assert(ASSERT),
        () => NO_WALLET,
      )
      expect(divergences().map(({ body }) => body)).toEqual([
        {
          event: "passkey_divergence",
          session_id: null,
          platform: "web-signup",
          app_version: "dev",
          props: {
            reason: "no_wallet_for_passkey",
            ceremony: "sign_in",
            os: "macos",
            browser: "chrome",
          },
        },
      ])
      // A hand-off's own row is identifier-free already; an ordinary sign-in's waits on consent.
      expect(posted()).toHaveLength(flow === "handoff" ? 1 : 0)
    },
  )

  it("sends one for an attempt that asked twice", async () => {
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, false)
    await passkeyTelemetry.track(
      { ceremony: "sign_in", flow: "enter" },
      async () => {
        await ceremony.assert(ASSERT)
        await ceremony.assert(ASSERT)
      },
      () => NO_WALLET,
    )
    expect(divergences()).toHaveLength(1)
  })

  it("carries the macOS version and whether the page's passkey call was replaced", async () => {
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      value: {
        platform: "macOS",
        brands: [],
        getHighEntropyValues: () => Promise.resolve({ platformVersion: "26.2.1" }),
      },
    })
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { get: () => {} },
    })
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, false)
    const error = await wrongKey()
    await passkeyTelemetry
      .track({ ceremony: "unlock", flow: "unlock" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      })
      .catch(() => {})
    expect(divergences().map(({ body }) => body.props)).toEqual([
      {
        reason: "local_copy_wrong_key",
        ceremony: "unlock",
        os: "macos",
        browser: "chrome",
        extension_present: "yes",
        os_version: "26.2",
      },
    ])
  })

  it.each<[string, string, "local" | "cross-device", "sign_in" | "unlock"]>([
    ["a Windows laptop's sign-in", CHROME_WINDOWS, "local", "sign_in"],
    ["a phone's sign-in", SAFARI_IPHONE, "local", "sign_in"],
    ["a Mac sign-in another device answered", CHROME_MAC, "cross-device", "sign_in"],
    ["a Mac unlock", CHROME_MAC, "local", "unlock"],
  ])("sends nothing for a no-wallet result on %s", async (_name, userAgent, route, kind) => {
    const { passkeyTelemetry, inner, ceremony } = await on(userAgent, false)
    inner.opts.route = route
    await passkeyTelemetry.track(
      { ceremony: kind, flow: kind === "sign_in" ? "enter" : "unlock" },
      () => ceremony.assert(ASSERT),
      () => NO_WALLET,
    )
    expect(divergences()).toEqual([])
  })

  it("sends nothing for a no-wallet result with no request, where no device answered", async () => {
    const { passkeyTelemetry } = await on(CHROME_MAC, false)
    passkeyTelemetry
      .begin({ ceremony: "sign_in", flow: "handoff" })
      .end({ outcome: "refused", reason: "no_wallet_for_passkey" })
    expect(divergences()).toEqual([])
  })

  it("sends nothing for a success or an ordinary mismatch", async () => {
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, true)
    const { StoredAddressMismatchError } = await import("@obsidion/front-core")
    await passkeyTelemetry.track({ ceremony: "sign_in", flow: "enter" }, () =>
      ceremony.assert(ASSERT),
    )
    await passkeyTelemetry
      .track({ ceremony: "unlock", flow: "unlock" }, async () => {
        await ceremony.assert(ASSERT)
        throw new StoredAddressMismatchError()
      })
      .catch(() => {})
    expect(posted()).toHaveLength(2)
    expect(divergences()).toEqual([])
  })

  it("sends nothing for a wrong key met outside a sign-in or unlock", async () => {
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, true)
    const error = await wrongKey()
    await passkeyTelemetry
      .track({ ceremony: "approve_tx", flow: "send" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      })
      .catch(() => {})
    expect(props()).toEqual([
      expect.objectContaining({ ceremony: "approve_tx", reason: "local_copy_wrong_key" }),
    ])
    expect(divergences()).toEqual([])
  })

  it("sends nothing with no analytics URL", async () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", "")
    const { passkeyTelemetry, ceremony } = await on(CHROME_MAC, true)
    const error = await wrongKey()
    await passkeyTelemetry
      .track({ ceremony: "unlock", flow: "unlock" }, async () => {
        await ceremony.assert(ASSERT)
        throw error
      })
      .catch(() => {})
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("the flow a signature belongs to", () => {
  it("is the newest proving screen holding an attempt, and other once none is", async () => {
    const { passkeyTelemetry } = await load()
    const { useProvingOutcome } = await import("../src/ui/hooks")
    const { makeWebauthnSignFn } = await import("../src/platform/auth/webauthnSigning")
    const outcomes: Record<string, ReturnType<typeof useProvingOutcome>> = {}
    const Probe = ({ flow }: { flow: string }) => {
      outcomes[flow] = useProvingOutcome(flow)
      return null
    }
    const container = document.createElement("div")
    const root = createRoot(container)
    const flows = ["send", "withdraw", "migration"]
    act(() => root.render(flows.map((flow) => createElement(Probe, { key: flow, flow }))))

    const { inner, created } = await authenticator(passkeyTelemetry.requestHook)
    const sign = makeWebauthnSignFn(
      passkeyTelemetry.wrap(inner),
      "localhost",
      created.credentialId,
      created.pubkey,
    )
    const signOnce = () => sign(Buffer.alloc(32, 7))

    outcomes.send.start("proving")
    await signOnce()
    outcomes.withdraw.start("proving")
    await signOnce()
    // Another screen letting go leaves the first one's flow in place.
    outcomes.withdraw.finish()
    await signOnce()
    outcomes.send.finish()
    await signOnce()
    // A flow outside the vocabulary is reported as other.
    outcomes.migration.start("proving")
    await signOnce()
    outcomes.migration.cancel()
    outcomes.send.start("proving")
    act(() => root.unmount())
    await signOnce()

    expect(props().map((event) => [event.ceremony, event.flow])).toEqual([
      ["approve_tx", "send"],
      ["approve_tx", "withdraw"],
      ["approve_tx", "send"],
      ["approve_tx", "other"],
      ["approve_tx", "other"],
      ["approve_tx", "other"],
    ])
  })

  // The claim that holds the signup flow drives its own signature, so its coverage lives with it,
  // in registrationClaimBurn.test.ts.
})
