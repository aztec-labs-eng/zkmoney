import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { recoverAddress, type Hex } from "viem"
import {
  AmbiguousPasskeyError,
  DeviceBoundPasskeyError,
  LocalPasskeyRequiredError,
  NoPrfError,
  NoWalletForPasskeyError,
  PhoneRequiredError,
  SingleSaltProviderError,
  UnsupportedProviderError,
  deriveMskHexFromPrf,
  parseUserAgent,
  passkeyWritten,
  type PasskeyCeremony,
  type PasskeyRequestHook,
  type PasskeyRequestScope,
} from "@obsidion/passkey-web"
import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  YUBIKEY_5_USB_A_AAGUID,
  ZERO_AAGUID,
} from "@obsidion/core/constants"
import {
  FakePasskeyCeremony,
  type FakeCeremonyOptions,
} from "../../passkey-web/test/support/fakePasskeyCeremony"
import {
  __setCeremonyForTests,
  __setMisreportsCrossDeviceForTests,
  __setPostureForTests,
  __setTrustsAttachmentLabelForTests,
  __setUserAgentForTests,
  __setExtraProvidersForTests,
  completeReservation,
  currentCampaignIdentity,
  passkeyHandoffHint,
  rpId,
  reserveName,
  selectCampaignIdentity,
} from "../src/registration/campaignAccount"
import {
  DOMAIN_RESERVATION_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
} from "../src/registration/accountServiceClient"
import { INVITE_CODE_HEADER } from "../lib/invite/constants"
import { rememberInviteArrival, resetInviteArrivalForTests } from "../src/lib/inviteArrival"

const OXIDE_ACCOUNT = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"
const CLAIM = { signature: `0x${"ab".repeat(65)}`, nonce: "1", deadline: "1790000000" }

type ApiOptions = {
  /** Bootstrap addresses (lowercased) the admission verify answers "known" for; "*" = all. */
  known?: string[] | "*"
  /** Force the admission verify to answer unavailable for every candidate. */
  verifyStatus?: number
  /** Answer 429 (unavailable) for any candidate not in `known`. */
  unavailableOthers?: boolean
  account?: { status: number; body: unknown }
  /** Per update-user call, the last repeating. */
  updateStatus?: number | number[]
  /** The recovery route's answer; 409 (nothing to recover) unless set. */
  recoverStatus?: number
}

type Seen = {
  accountQuery?: URLSearchParams
  reserveBody?: Record<string, string>
  reserveHeaders?: Headers
  updateBody?: Record<string, unknown>
  updateCalls: number
  recoverBody?: Record<string, unknown>
  recoverHeaders?: Headers
  signInBody?: Record<string, unknown>
  signInHeaders?: Headers
  verifiedAddresses: string[]
  /** Metric pings, as posted. */
  pings: { init: RequestInit; raw: string }[]
}

function stubApi(options: ApiOptions = {}): Seen {
  const seen: Seen = { verifiedAddresses: [], updateCalls: 0, pings: [] }
  const updateStatus = () => {
    const statuses = [options.updateStatus ?? 200].flat()
    return statuses[Math.min(seen.updateCalls++, statuses.length - 1)]
  }
  const account = options.account ?? { status: 200, body: { account: OXIDE_ACCOUNT } }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
      switch (url.pathname) {
        case "/api/auth/siwe/nonce":
          return json({ nonce: "n" })
        case "/api/auth/siwe/verify":
          seen.signInBody = JSON.parse(String(init?.body))
          seen.signInHeaders = new Headers(init?.headers)
          return json({})
        case "/api/admission/verify": {
          const body = JSON.parse(String(init?.body)) as { address: string }
          seen.verifiedAddresses.push(body.address)
          if (options.verifyStatus) return json({ statusCode: options.verifyStatus }, options.verifyStatus)
          const known =
            options.known === "*" || (options.known ?? []).includes(body.address.toLowerCase())
          if (known) return json({ status: "queued", queuePosition: 1 }, 200)
          if (options.unavailableOthers) return json({ statusCode: 429 }, 429)
          return json({ statusCode: 404, statusMessage: "Unknown address" }, 404)
        }
        case "/api/registration/account":
          seen.accountQuery = url.searchParams
          return json(account.body, account.status)
        case "/api/registration/reserve":
          seen.reserveBody = JSON.parse(String(init?.body))
          seen.reserveHeaders = new Headers(init?.headers)
          return json(CLAIM)
        case "/api/registration/reservation":
          seen.recoverBody = JSON.parse(String(init?.body))
          seen.recoverHeaders = new Headers(init?.headers)
          return json({ handle: seen.recoverBody!.handle }, options.recoverStatus ?? 409)
        case "/api/auth/update-user": {
          seen.updateBody = JSON.parse(String(init?.body))
          const status = updateStatus()
          if (status !== 200) return json({ statusCode: status }, status)
          return json({
            user: {
              id: "u1",
              name: "n",
              image: null,
              handle: "alice",
              inviteCountGeneral: 0,
              inviteCountShareOnX: 0,
              tagEarned: false,
            },
          })
        }
        case "/svc/usage/events":
          seen.pings.push({ init: init!, raw: String(init?.body) })
          return new Response(null, { status: 204 })
        default:
          throw new Error(`unexpected fetch ${url.pathname}`)
      }
    }),
  )
  return seen
}

function installLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  })
}

/** A phone provider: platform attachment, local route, both slots, backup-eligible. */
const phoneFake = (over: FakeCeremonyOptions = {}) =>
  new FakePasskeyCeremony({ manager: "gpm", route: "local", ...over })
/** A laptop-over-QR provider: cross-platform attachment, cross-device route. */
const laptopFake = (over: FakeCeremonyOptions = {}) =>
  new FakePasskeyCeremony({ manager: "gpm", route: "cross-device", ...over })

beforeEach(() => {
  installLocalStorage()
  vi.stubGlobal("window", { location: { host: "localhost:3000", origin: "http://localhost:3000" } })
  __setExtraProvidersForTests(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  __setCeremonyForTests(new FakePasskeyCeremony())
  __setPostureForTests(undefined)
  __setMisreportsCrossDeviceForTests(undefined)
  __setTrustsAttachmentLabelForTests(undefined)
  __setUserAgentForTests(undefined)
  __setExtraProvidersForTests(undefined)
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("creation binds the route's slot and carries every candidate", () => {
  it("phone posture derives the account from the second slot, candidates both", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("second")
    expect(identity.candidates.first).toMatch(/^0x[0-9a-f]{64}$/)
    expect(identity.candidates.second).toMatch(/^0x[0-9a-f]{64}$/)
    expect(identity.address).toBe(currentCampaignIdentity()?.address)
    const hint = JSON.parse(localStorage.getItem("lcw.passkey-hint") ?? "null")
    expect(hint.rpId).toBe("localhost")
    expect(hint.hint.credentialId).toBeTruthy()
    expect(hint.hint.pubkeyHex).toMatch(/^[0-9a-f]{128}$/)
  })

  it("laptop posture derives the account from the first slot", async () => {
    stubApi()
    __setCeremonyForTests(laptopFake())
    __setPostureForTests("laptop")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("first")
  })

  it("gives a laptop five minutes to answer, and a phone the default", async () => {
    stubApi()
    const laptop = laptopFake()
    __setCeremonyForTests(laptop)
    __setPostureForTests("laptop")
    await selectCampaignIdentity("create", "alice")
    expect(laptop.creates[0]!.timeoutMs).toBe(300_000)
    const phone = phoneFake()
    __setCeremonyForTests(phone)
    __setPostureForTests("phone")
    await selectCampaignIdentity("create", "alice")
    expect(phone.creates[0]!.timeoutMs).toBeUndefined()
  })

  it("writes where the passkey is being made into its handle, as the page claims it", async () => {
    stubApi()
    const laptop = laptopFake()
    __setCeremonyForTests(laptop)
    __setPostureForTests("laptop")
    __setUserAgentForTests(() =>
      Promise.resolve(
        parseUserAgent({
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
          userAgentData: {
            platform: "Windows",
            platformVersion: "15.0.0",
            architecture: "x86",
            brands: [],
          },
        }),
      ),
    )
    await selectCampaignIdentity("create", "alice")
    // A laptop asking for a phone claims the route only: the phone is not this device.
    expect(laptop.creates[0]!.provenance).toEqual({
      context: "windows_qr",
      osVersion: {},
      chip: "unknown",
    })
  })

  it("waits on Client Hints only briefly before the request goes out", async () => {
    stubApi()
    const laptop = laptopFake()
    __setCeremonyForTests(laptop)
    __setPostureForTests("laptop")
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
      userAgentData: {
        platform: "macOS",
        brands: [],
        getHighEntropyValues: () => new Promise(() => {}),
      },
    })
    vi.useFakeTimers()
    try {
      const selecting = selectCampaignIdentity("create", "alice")
      await vi.advanceTimersByTimeAsync(1000)
      await selecting
    } finally {
      vi.useRealTimers()
    }
    expect(laptop.creates[0]!.provenance).toEqual({
      context: "mac_qr",
      osVersion: {},
      chip: "unknown",
    })
  })
})

describe("a selection its caller ended", () => {
  it("publishes no identity, and the hand-off still reads the passkey stored before it", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const earlier = await selectCampaignIdentity("create", "alice")
    const stored = passkeyHandoffHint()
    expect(stored?.credentialId).toBe(earlier.passkey.credentialId)

    // Ended while the page's claims are still being read: no request is sent.
    const late = phoneFake()
    __setCeremonyForTests(late)
    let release!: () => void
    __setUserAgentForTests(
      () =>
        new Promise((resolve) => {
          release = () => resolve(parseUserAgent({ userAgent: "" }))
        }),
    )
    const gone = new AbortController()
    const selecting = selectCampaignIdentity("create", "bob", undefined, undefined, gone.signal)
    gone.abort()
    release()
    await expect(selecting).rejects.toMatchObject({ name: "AbortError" })
    expect(late.creates).toHaveLength(0)
    // Cleared when the entry began, as on every entry, and not replaced.
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(passkeyHandoffHint()).toEqual(stored)
  })

  it("a creation ended after its request went out publishes nothing, and asks for the late passkey's removal", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const earlier = await selectCampaignIdentity("create", "alice")
    const stored = passkeyHandoffHint()
    expect(stored?.credentialId).toBe(earlier.passkey.credentialId)
    const removals = vi.fn(async () => {})
    vi.stubGlobal("PublicKeyCredential", { signalUnknownCredential: removals })

    // The fake answers whatever its signal says, as a browser that ignores an abort does.
    const late = phoneFake()
    let issued!: () => void
    const wasIssued = new Promise<void>((resolve) => (issued = resolve))
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    __setCeremonyForTests({
      create: async (request) => {
        issued()
        await held
        return late.create(request)
      },
      assert: (request) => late.assert(request),
    })
    const gone = new AbortController()
    const selecting = selectCampaignIdentity("create", "bob", undefined, undefined, gone.signal)
    await wasIssued
    gone.abort()
    release()
    await expect(selecting).rejects.toMatchObject({ name: "AbortError" })
    expect(late.creates[0]!.signal).toBe(gone.signal)
    expect(removals).toHaveBeenCalledWith({
      rpId: rpId(),
      credentialId: [...late.creds.keys()][0],
    })
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(passkeyHandoffHint()).toEqual(stored)
  })

  it("a sign-in ended while its account was being looked up publishes nothing, and removes nothing", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const created = await selectCampaignIdentity("create", "alice")
    const stored = passkeyHandoffHint()
    const removals = vi.fn(async () => {})
    vi.stubGlobal("PublicKeyCredential", { signalUnknownCredential: removals })

    // The passkey answers, then the caller ends the sign-in during the lookup that follows.
    stubApi({ known: [created.address.toLowerCase()] })
    const answer = globalThis.fetch
    const gone = new AbortController()
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).includes("/api/admission/verify")) gone.abort()
      return answer(...args)
    })
    await expect(
      selectCampaignIdentity("passkey", "alice", undefined, undefined, gone.signal),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(passkeyHandoffHint()).toEqual(stored)
    expect(removals).not.toHaveBeenCalled()
  })
})

describe("creation route and gate refusals leave no identity", () => {
  const cases: [string, () => FakePasskeyCeremony, "phone" | "laptop", unknown][] = [
    ["laptop answered locally", () => phoneFake(), "laptop", PhoneRequiredError],
    ["phone answered by another device", () => laptopFake(), "phone", LocalPasskeyRequiredError],
    ["device-bound", () => phoneFake({ backupEligible: false }), "phone", DeviceBoundPasskeyError],
    ["one salt only", () => phoneFake({ secondSlot: false }), "phone", SingleSaltProviderError],
    ["no PRF at all", () => phoneFake({ prfAtCreate: false, prfAtAssert: false }), "phone", NoPrfError],
  ]
  it.each(cases)("%s → refusal, nothing cached or stored", async (_name, fake, posture, Err) => {
    stubApi()
    __setCeremonyForTests(fake())
    __setPostureForTests(posture)
    await expect(selectCampaignIdentity("create", "alice")).rejects.toBeInstanceOf(Err as never)
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
  })

  it("names what answered a laptop locally only when the browser's label is trusted", async () => {
    stubApi()
    __setPostureForTests("laptop")
    __setCeremonyForTests(phoneFake({ aaguid: GPM_AAGUID }))
    __setTrustsAttachmentLabelForTests(true)
    await expect(selectCampaignIdentity("create", "alice")).rejects.toMatchObject({
      name: "PhoneRequiredError",
      providerName: "Google Password Manager",
    })
    __setCeremonyForTests(phoneFake({ aaguid: GPM_AAGUID }))
    __setTrustsAttachmentLabelForTests(false)
    // Unnamed, a sign-up is told where to create the passkey.
    await expect(selectCampaignIdentity("create", "alice")).rejects.toMatchObject({
      name: "PhoneRequiredError",
      providerName: undefined,
      message: new PhoneRequiredError({ ceremony: "create" }).message,
    })
  })

  it("with no fixed answer, the live browser decides whether a refusal names the provider", async () => {
    stubApi()
    __setPostureForTests("laptop")
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    })
    __setCeremonyForTests(phoneFake({ aaguid: GPM_AAGUID }))
    await expect(selectCampaignIdentity("create", "alice")).rejects.toMatchObject({
      providerName: "Google Password Manager",
    })
  })
})

describe("only measured providers may create a campaign account", () => {
  const UNMEASURED = "01020304-0506-0708-090a-0b0c0d0e0f10"

  it("refuses an unmeasured provider, naming it where it can", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake({ aaguid: "d548826e-79b4-db40-a3d8-11116f7e8349" }))
    __setPostureForTests("phone")
    await expect(selectCampaignIdentity("create", "alice")).rejects.toBeInstanceOf(
      UnsupportedProviderError,
    )
    await expect(selectCampaignIdentity("create", "alice")).rejects.toThrow(/Bitwarden/)
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
    // The refusal reaches the screen as the driver threw it: marked as written.
    const refused = await selectCampaignIdentity("create", "alice").catch((e: unknown) => e)
    expect(passkeyWritten(refused)).toBe(true)
  })

  it("admits a measured manager and an all-zero id", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake({ aaguid: GPM_AAGUID }))
    __setPostureForTests("phone")
    expect((await selectCampaignIdentity("create", "alice")).address).toMatch(/^0x[0-9a-fA-F]{40}$/)

    stubApi()
    __setCeremonyForTests(phoneFake({ aaguid: ZERO_AAGUID }))
    expect((await selectCampaignIdentity("create", "alice")).address).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it("admits an id only when the seam lists it; production lists none", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake({ aaguid: UNMEASURED }))
    __setPostureForTests("phone")
    await expect(selectCampaignIdentity("create", "alice")).rejects.toThrow(
      /can't protect a wallet/,
    )

    __setExtraProvidersForTests([UNMEASURED])
    stubApi()
    __setCeremonyForTests(phoneFake({ aaguid: UNMEASURED }))
    expect((await selectCampaignIdentity("create", "alice")).address).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })
})

describe("reserveName binds the claim to the wallet's subject", () => {
  it("reserves under the predicted OxideAccount for the wallet's keyId, never the bootstrap EOA", async () => {
    const seen = stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    const outcome = await reserveName("alice", "oxidestaging.eth")
    expect(outcome).toEqual({ kind: "reserved", claim: CLAIM })
    expect(seen.accountQuery?.get("bootstrap")).toBe(identity.address)
    expect(seen.reserveBody?.keyId).toBe(identity.address.toLowerCase())
    expect(seen.reserveBody?.userAddress).toBe(OXIDE_ACCOUNT)
    // The proxy binds this to the signed-in user, so the name and the hash travel together.
    expect(seen.reserveBody?.handle).toBe("alice")
  })

  it("signs the request preimage over the predicted subject with the bootstrap key", async () => {
    const seen = stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    await reserveName("alice", "oxidestaging.eth")
    const preimage = DOMAIN_SIGN_PREIMAGE(seen.reserveBody!.nameHash, OXIDE_ACCOUNT)
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(preimage))
    const hash = `0x${Buffer.from(digest).toString("hex")}` as Hex
    const signature = seen.reserveHeaders?.get("x-obsidion-bootstrap-signature") as Hex
    expect(await recoverAddress({ hash, signature })).toBe(identity.address)
  })

  it("asks to retry, and reserves nothing, when the claim server cannot predict the account", async () => {
    const seen = stubApi({ account: { status: 503, body: { error: "unavailable" } } })
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    await selectCampaignIdentity("create", "alice")
    expect(await reserveName("alice", "oxidestaging.eth")).toEqual({
      kind: "retry",
      retryAfterSec: undefined,
    })
    expect(seen.reserveBody).toBeUndefined()
  })
})

describe("sign-in carries the invite the page arrived with", () => {
  afterEach(() => resetInviteArrivalForTests())

  async function signInSeen(): Promise<Seen> {
    const seen = stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    await selectCampaignIdentity("create", "alice")
    await reserveName("alice", "oxidestaging.eth")
    return seen
  }

  it("sends the arrival code as a header, leaving the body as it was", async () => {
    rememberInviteArrival("bcd2345")
    const seen = await signInSeen()
    expect(seen.signInHeaders?.get(INVITE_CODE_HEADER)).toBe("bcd2345")
    expect(Object.keys(seen.signInBody ?? {}).sort()).toEqual([
      "chainId",
      "message",
      "signature",
      "walletAddress",
    ])
  })

  it("sends no header without an arrival code", async () => {
    const seen = await signInSeen()
    expect(seen.signInHeaders).toBeDefined()
    expect(seen.signInHeaders?.get(INVITE_CODE_HEADER)).toBeNull()
  })
})

describe("a wallet whose key lives on a security key", () => {
  /** A roaming key on a laptop: another device's answer over USB, and no backup by design. */
  const keyFake = (over = {}) =>
    new FakePasskeyCeremony({
      manager: "security-key",
      route: "cross-device",
      transports: ["usb"],
      backupEligible: false,
      ...over,
    })

  it("creates an identity the backup gate would otherwise refuse, bound to the first slot", async () => {
    stubApi()
    __setCeremonyForTests(keyFake())
    __setPostureForTests("laptop")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("first")
    expect(identity.candidates.first).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("creates from the chained assertion, which is where a key usually returns its key material", async () => {
    stubApi()
    __setCeremonyForTests(keyFake({ prfAtCreate: false }))
    __setPostureForTests("laptop")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("first")
    expect(identity.candidates.first).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("keeps the key's creation transports on the hint, and reuses them on a sign-in with that key", async () => {
    stubApi()
    __setCeremonyForTests(keyFake())
    __setPostureForTests("laptop")
    const created = await selectCampaignIdentity("create", "alice")
    expect(created.passkey.transports).toEqual(["usb"])
    expect(passkeyHandoffHint()?.transports).toEqual(["usb"])
    const hint = JSON.parse(localStorage.getItem("lcw.passkey-hint") ?? "null")
    expect(hint.hint.transports).toEqual(["usb"])

    stubApi({ known: [created.address.toLowerCase()] })
    const entered = await selectCampaignIdentity("passkey", "alice")
    expect(entered.address).toBe(created.address)
    expect(entered.passkey.transports).toEqual(["usb"])
    expect(entered.passkey.pubkeyHex).toBe(created.passkey.pubkeyHex)

    localStorage.removeItem("lcw.passkey-hint")
    stubApi({ known: [created.address.toLowerCase()] })
    const forgotten = await selectCampaignIdentity("passkey", "alice")
    expect(forgotten.passkey).not.toHaveProperty("transports")
    expect(forgotten.passkey).not.toHaveProperty("pubkeyHex")
  })

  it("a creation that reports no transports stores a hint without them", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake({ transports: [] }))
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.passkey).not.toHaveProperty("transports")
    expect(passkeyHandoffHint()).not.toHaveProperty("transports")
  })

  it("takes a key on a phone too, on both the direct and the chained path", async () => {
    for (const over of [{}, { prfAtCreate: false }]) {
      stubApi()
      __setCeremonyForTests(keyFake(over))
      __setPostureForTests("phone")
      const identity = await selectCampaignIdentity("create", "alice")
      expect(identity.slot).toBe("first")
      expect(identity.candidates.first).toMatch(/^0x[0-9a-f]{64}$/)
    }
  })

  it("still refuses a phone handed to another phone over QR", async () => {
    stubApi()
    __setCeremonyForTests(
      new FakePasskeyCeremony({ manager: "icloud", route: "cross-device", backupEligible: true }),
    )
    __setPostureForTests("phone")
    await expect(selectCampaignIdentity("create", "alice")).rejects.toThrow(
      expect.objectContaining({ name: "LocalPasskeyRequiredError" }),
    )
  })

  it("signs the same key back in, still reporting no backup", async () => {
    const fake = keyFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    stubApi()
    const created = await selectCampaignIdentity("create", "alice")

    stubApi({ known: [created.address.toLowerCase()] })
    const entered = await selectCampaignIdentity("passkey", "alice")
    expect(entered.address).toBe(created.address)
  })

  it("opens nothing when the campaign knows no candidate, whatever the backup flag says", async () => {
    const fake = keyFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    stubApi()
    await selectCampaignIdentity("create", "alice")

    const seen = stubApi({ known: [] })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toBeInstanceOf(
      NoWalletForPasskeyError,
    )
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(seen.reserveBody).toBeUndefined()
  })
})

describe("a browser that mislabels a cross-device answer", () => {
  /** iCloud Keychain on the phone, reached over QR, labelled as the laptop's own. */
  const applePhone = (over: FakeCeremonyOptions = {}) =>
    new FakePasskeyCeremony({
      manager: "icloud",
      route: "cross-device",
      aaguid: APPLE_ICLOUD_AAGUID,
      transports: ["hybrid", "internal"],
      attachment: "platform",
      ...over,
    })
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  it("reads the live user agent when the seam is unset", async () => {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
    })
    stubApi()
    __setCeremonyForTests(applePhone())
    __setPostureForTests("laptop")
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("first")
  })

  it("creates on a laptop from Apple's mislabelled answer, bound to the first slot", async () => {
    stubApi()
    const fake = applePhone()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    __setMisreportsCrossDeviceForTests(true)
    const identity = await selectCampaignIdentity("create", "alice")
    expect(identity.slot).toBe("first")
    const credentialId = [...fake.creds.keys()][0]!
    expect(identity.candidates.first).toBe(deriveMskHexFromPrf(fake.prfFor(credentialId, "first")))
    expect(passkeyHandoffHint()?.credentialId).toBe(credentialId)
    await flush()
    expect(JSON.parse(localStorage.getItem("lcw.passkeyEnv")!).attachment).toBe("platform")
  })

  it("without the seam the mislabel is refused as before, leaving nothing behind", async () => {
    stubApi()
    __setCeremonyForTests(applePhone())
    __setPostureForTests("laptop")
    __setMisreportsCrossDeviceForTests(false)
    await expect(selectCampaignIdentity("create", "alice")).rejects.toBeInstanceOf(
      PhoneRequiredError,
    )
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
  })

  it("corrects only a measured phone provider over the phone route, never an unmeasured one or a key", async () => {
    const key = new FakePasskeyCeremony({
      manager: "security-key",
      route: "cross-device",
      transports: ["usb"],
      backupEligible: false,
      aaguid: YUBIKEY_5_USB_A_AAGUID,
      attachment: "platform",
    })
    const manager = laptopFake({
      aaguid: "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f",
      transports: ["hybrid"],
      attachment: "platform",
    })
    for (const fake of [manager, key]) {
      stubApi()
      __setCeremonyForTests(fake)
      __setPostureForTests("laptop")
      __setMisreportsCrossDeviceForTests(true)
      await expect(selectCampaignIdentity("create", "alice")).rejects.toBeInstanceOf(
        PhoneRequiredError,
      )
      expect(currentCampaignIdentity()).toBeUndefined()
    }
  })

  it("signs in on a laptop from this computer's own copy, labelled either way", async () => {
    const fake = phoneFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("phone")
    stubApi()
    const phone = await selectCampaignIdentity("create", "alice")

    // A sign-in admits the local copy: a `platform` answer passes whether or not the browser is
    // known to mislabel, and the request names this computer without a security key, so a
    // password manager's extension may answer.
    fake.opts.route = "cross-device"
    fake.opts.attachment = "platform"
    __setPostureForTests("laptop")
    for (const misreports of [false, true]) {
      __setMisreportsCrossDeviceForTests(misreports)
      stubApi({ known: [phone.address.toLowerCase()] })
      const entered = await selectCampaignIdentity("passkey", "alice")
      expect(entered.address).toBe(phone.address)
      expect(fake.assertRequests.at(-1)?.hints).toEqual(["client-device"])
    }

    stubApi({ known: [] })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toBeInstanceOf(
      NoWalletForPasskeyError,
    )
    expect(currentCampaignIdentity()).toBeUndefined()
  })
})

describe("sign-in over QR anchors on the campaign's own record", () => {
  it("signs in as the created key when only its address is known to the campaign", async () => {
    // Create on the phone, then assert the same credential from a laptop over QR: the cross-device
    // first candidate reduces to the phone's second-slot key, which is the one the campaign knows.
    const fake = phoneFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("phone")
    stubApi()
    const phone = await selectCampaignIdentity("create", "alice")
    const knownAddress = phone.address.toLowerCase()

    fake.opts.route = "cross-device"
    __setPostureForTests("laptop")
    const seen = stubApi({ known: [knownAddress] })
    const entered = await selectCampaignIdentity("passkey", "alice")
    expect(entered.address).toBe(phone.address)
    // Both candidates were asked about; the QR route's slots differ, so two distinct addresses.
    expect(new Set(seen.verifiedAddresses.map((a) => a.toLowerCase())).size).toBe(2)
  })

  it("refuses a passkey no candidate of which the campaign knows", async () => {
    const fake = laptopFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    // Populate the fake's credential first (a create the campaign never learned of).
    stubApi()
    await selectCampaignIdentity("create", "alice")

    const seen = stubApi({ known: [] })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toBeInstanceOf(
      NoWalletForPasskeyError,
    )
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(seen.reserveBody).toBeUndefined()
  })

  it("refuses when more than one candidate is known", async () => {
    const fake = laptopFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    stubApi()
    await selectCampaignIdentity("create", "alice")
    stubApi({ known: "*" })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toBeInstanceOf(
      AmbiguousPasskeyError,
    )
  })

  it("aborts the sign-in, caching nothing, when a candidate's verify is unavailable", async () => {
    const fake = laptopFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("laptop")
    stubApi()
    await selectCampaignIdentity("create", "alice")
    const seen = stubApi({ verifyStatus: 429 })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toThrow()
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(seen.reserveBody).toBeUndefined()
  })

  it("aborts even when one candidate is known and its sibling is unavailable", async () => {
    const fake = phoneFake()
    __setCeremonyForTests(fake)
    __setPostureForTests("phone")
    stubApi()
    const phone = await selectCampaignIdentity("create", "alice")
    // The QR route's first candidate is the known key; the second is unavailable, not merely unknown.
    fake.opts.route = "cross-device"
    __setPostureForTests("laptop")
    const seen = stubApi({ known: [phone.address.toLowerCase()], unavailableOthers: true })
    await expect(selectCampaignIdentity("passkey", "alice")).rejects.toThrow()
    expect(currentCampaignIdentity()).toBeUndefined()
    expect(seen.reserveBody).toBeUndefined()
  })
})

describe("an explicit entry always runs a fresh ceremony", () => {
  it("a failed selection after a cached identity leaves nothing cached", async () => {
    stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const a = await selectCampaignIdentity("create", "alice")
    expect(currentCampaignIdentity()).toBe(a)
    // A laptop answered locally is a refusal; the cache must not survive it.
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("laptop")
    await expect(selectCampaignIdentity("create", "alice")).rejects.toBeInstanceOf(
      PhoneRequiredError,
    )
    expect(currentCampaignIdentity()).toBeUndefined()
  })
})

describe("completeReservation binds the name to the selected key", () => {
  it("sends the selected bootstrap address and returns the bound user", async () => {
    const seen = stubApi()
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    const user = await completeReservation("alice")
    expect(user?.handle).toBe("alice")
    expect(seen.updateBody).toMatchObject({ handle: "alice", bootstrapAddress: identity.address })
  })

  it("throws when the server refuses the write as a different key (409)", async () => {
    const seen = stubApi({ updateStatus: 409 })
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    await selectCampaignIdentity("create", "alice")
    await expect(completeReservation("alice")).rejects.toThrow(/session changed/i)
    // The claim server held nothing to recover, so the write was not repeated.
    expect(seen.recoverBody?.handle).toBe("alice")
    expect(seen.updateCalls).toBe(1)
  })

  it("recovers a reservation the campaign never recorded, then saves the name again", async () => {
    const seen = stubApi({ updateStatus: [409, 200], recoverStatus: 200 })
    __setCeremonyForTests(phoneFake())
    __setPostureForTests("phone")
    const identity = await selectCampaignIdentity("create", "alice")
    const user = await completeReservation("alice")
    expect(user?.handle).toBe("alice")
    expect(seen.updateCalls).toBe(2)
    const keyId = identity.address.toLowerCase()
    expect(seen.recoverBody).toEqual({ keyId, timestamp: expect.any(Number), handle: "alice" })
    expect(Math.abs((seen.recoverBody!.timestamp as number) - Date.now() / 1000)).toBeLessThan(5)
    // Signed by the same key the reservation was made under, over the claim server's preimage.
    const preimage = DOMAIN_RESERVATION_PREIMAGE(keyId, seen.recoverBody!.timestamp as number)
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(preimage))
    const hash = `0x${Buffer.from(digest).toString("hex")}` as Hex
    const signature = seen.recoverHeaders?.get("x-obsidion-bootstrap-signature") as Hex
    expect(await recoverAddress({ hash, signature })).toBe(identity.address)
  })
})

describe("RP-scoped handoff hints", () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each([undefined, "wallet.zk.money", "staging.zk.money"])("drops a saved hint from %s", (oldRp) => {
    __setCeremonyForTests(phoneFake())
    vi.stubEnv("VITE_PASSKEY_ENVIRONMENT", "production")
    const hint = { credentialId: "old-credential" }
    localStorage.setItem("lcw.passkey-hint", JSON.stringify(oldRp ? { rpId: oldRp, hint } : hint))
    expect(passkeyHandoffHint()).toBeNull()
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
  })

  it("keeps a hint under the deployment RP", () => {
    __setCeremonyForTests(phoneFake())
    vi.stubEnv("VITE_PASSKEY_ENVIRONMENT", "production")
    const hint = { credentialId: "current-credential" }
    localStorage.setItem("lcw.passkey-hint", JSON.stringify({ rpId: rpId(), hint }))
    expect(passkeyHandoffHint()).toEqual(hint)
  })
})

describe("a passkey attempt reports one identifier-free result", () => {
  const BITWARDEN_AAGUID = "d548826e-79b4-db40-a3d8-11116f7e8349"
  /** This test's page load: the tracker and the modules that report to it, imported anew. */
  let page: {
    passkeyTelemetry: typeof import("../src/lib/passkeyTelemetry").passkeyTelemetry
    account: typeof import("../src/registration/campaignAccount")
    passkeyWeb: typeof import("@obsidion/passkey-web")
    admission: typeof import("../src/registration/admissionLookup")
  }

  beforeEach(async () => {
    vi.resetModules()
    page = {
      passkeyTelemetry: (await import("../src/lib/passkeyTelemetry")).passkeyTelemetry,
      account: await import("../src/registration/campaignAccount"),
      passkeyWeb: await import("@obsidion/passkey-web"),
      admission: await import("../src/registration/admissionLookup"),
    }
  })

  const onRequest: PasskeyRequestHook = (signal) => page.passkeyTelemetry.requestHook(signal)
  /** The page's ceremony, on a phone. */
  const onPhone = (ceremony: PasskeyCeremony) => {
    page.account.__setCeremonyForTests(ceremony)
    page.account.__setPostureForTests("phone")
  }
  const select = (entry: "create" | "passkey", own?: PasskeyRequestScope) =>
    page.account.selectCampaignIdentity(entry, "alice", undefined, own)

  /** Register opens the attempt around the selection, and names its requests; here the test does. */
  const attempt = <T>(
    ceremony: "create" | "sign_in",
    run: (own: PasskeyRequestScope) => Promise<T>,
  ) => page.passkeyTelemetry.track({ ceremony }, run)

  const passkeyPings = (seen: Seen) =>
    seen.pings.filter(({ raw }) => JSON.parse(raw).event === "passkey_ceremony")
  const passkeyProps = (seen: Seen) => passkeyPings(seen).map(({ raw }) => JSON.parse(raw).props)

  /** Issues each request, then rejects it with `error`, as a browser sheet that closes does. */
  const rejecting = (error: unknown): PasskeyCeremony => ({
    async create(request) {
      onRequest({ phase: "issued", kind: "create", request })
      throw error
    },
    async assert(request) {
      onRequest({ phase: "issued", kind: "assert", request })
      throw error
    },
  })

  /** A phone passkey the campaign never learned of, for the sign-in cases. */
  async function created(fake: FakePasskeyCeremony): Promise<void> {
    stubApi()
    onPhone(fake)
    await attempt("create", (own) => select("create", own))
  }

  it("a created account posts one campaign ping with no id, key or user agent", async () => {
    const seen = stubApi()
    onPhone(phoneFake({ aaguid: GPM_AAGUID, onRequest }))
    const identity = await attempt("create", (own) => select("create", own))

    const pings = passkeyPings(seen)
    expect(pings).toHaveLength(1)
    expect(pings[0]!.init.credentials).toBe("omit")
    expect(JSON.parse(pings[0]!.raw)).toEqual({
      event: "passkey_ceremony",
      platform: "campaign-web",
      app_version: "1",
      props: expect.objectContaining({
        ceremony: "create",
        outcome: "succeeded",
        provider: "google_password_manager",
        credential_created: "yes",
        route: "same_device",
        prompts: "1",
        attempt: "1",
      }),
    })
    for (const leak of [
      "session_id",
      "aaguid",
      "credentialId",
      "pubkey",
      GPM_AAGUID,
      identity.passkey.credentialId,
      identity.passkey.pubkeyHex!,
      navigator.userAgent,
    ]) {
      expect(pings[0]!.raw).not.toContain(leak)
    }
  })

  it("a dismissed sheet is a closed prompt, and the caller still gets the browser's error", async () => {
    const seen = stubApi()
    const dismissed = new DOMException("Dismissed", "NotAllowedError")
    onPhone(rejecting(dismissed))
    await expect(attempt("create", (own) => select("create", own))).rejects.toBe(dismissed)
    expect(passkeyProps(seen)).toEqual([
      expect.objectContaining({
        ceremony: "create",
        outcome: "cancelled",
        reason: "prompt_closed",
        credential_created: "no",
        prompts: "1",
        attempt: "1",
      }),
    ])
  })

  it("an unmeasured provider is refused and named by its slug", async () => {
    const seen = stubApi()
    onPhone(phoneFake({ aaguid: BITWARDEN_AAGUID, onRequest }))
    await expect(attempt("create", (own) => select("create", own))).rejects.toBeInstanceOf(
      page.passkeyWeb.UnsupportedProviderError,
    )
    expect(passkeyProps(seen)).toEqual([
      expect.objectContaining({
        ceremony: "create",
        outcome: "refused",
        reason: "provider_not_supported",
        provider: "bitwarden",
        credential_created: "yes",
        attempt: "1",
      }),
    ])
    expect(passkeyPings(seen)[0]!.raw).not.toContain(BITWARDEN_AAGUID)
  })

  it("a sign-in the campaign knows no account for is refused", async () => {
    const fake = phoneFake({ onRequest })
    await created(fake)
    const seen = stubApi({ known: [] })
    await expect(attempt("sign_in", (own) => select("passkey", own))).rejects.toBeInstanceOf(
      page.passkeyWeb.NoWalletForPasskeyError,
    )
    expect(passkeyProps(seen)).toEqual([
      expect.objectContaining({
        ceremony: "sign_in",
        outcome: "refused",
        reason: "no_wallet_for_passkey",
        prompts: "1",
        attempt: "2",
      }),
    ])
    expect(passkeyProps(seen)[0]).not.toHaveProperty("credential_created")
  })

  it("an admission outage after the passkey answered fails after the prompt", async () => {
    const fake = phoneFake({ onRequest })
    await created(fake)
    const seen = stubApi({ verifyStatus: 503 })
    await expect(attempt("sign_in", (own) => select("passkey", own))).rejects.toBeInstanceOf(
      page.admission.AdmissionUnavailableError,
    )
    expect(passkeyProps(seen)).toEqual([
      expect.objectContaining({
        ceremony: "sign_in",
        outcome: "failed",
        reason: "after_prompt",
        attempt: "2",
      }),
    ])
  })
})
