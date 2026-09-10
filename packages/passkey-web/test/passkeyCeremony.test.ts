// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { hexToBytes } from "../src/ceremony/bytes.js"
import {
  BrowserPasskeyCeremony,
  type CeremonyTiming,
  decodePrfSlot,
  passkeysSupported,
} from "../src/ceremony/passkeyCeremony.js"

function fakeAssertionCredential(id = "cred-1") {
  return {
    id,
    authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({}),
    response: {
      signature: new Uint8Array([1, 2, 3]).buffer,
      authenticatorData: new Uint8Array(37).buffer,
      clientDataJSON: new Uint8Array([4, 5]).buffer,
    },
  }
}

const request = { rpId: "localhost", challenge: new Uint8Array(32) }

/** Fast enough to keep the suite quick; the production values are minutes/seconds. */
const timing: CeremonyTiming = {
  handoffWaitMs: 30,
  teardownWaitMs: 5,
  focusWaitMs: 10,
  pendingRetryDelaysMs: [1, 1, 1, 1],
  createTimeoutMs: 50,
}

const pendingError = () => new DOMException("A request is already pending.", "NotAllowedError")

/** A request that only ever settles when its abort signal fires. */
function wedged() {
  return (options: CredentialRequestOptions) =>
    new Promise((_, reject) => {
      options.signal!.addEventListener("abort", () => reject(options.signal!.reason))
    })
}

describe("passkeysSupported", () => {
  it("needs WebAuthn and Web Locks, which the setup file stubs under jsdom", () => {
    expect(passkeysSupported()).toBe(true)
  })
})

describe("BrowserPasskeyCeremony tab slot", () => {
  const get = vi.fn()

  beforeEach(() => {
    get.mockReset()
    Object.defineProperty(navigator, "credentials", {
      value: { get, create: vi.fn() },
      configurable: true,
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
  })

  it("names the recorded transports on the credential it allows", async () => {
    get.mockResolvedValueOnce(fakeAssertionCredential())
    await new BrowserPasskeyCeremony(timing).assert({
      ...request,
      credentialIds: ["Y3JlZC0x"],
      transports: ["hybrid"],
    })
    const { publicKey } = get.mock.calls[0]![0] as CredentialRequestOptions
    expect(publicKey!.allowCredentials).toMatchObject([
      { type: "public-key", transports: ["hybrid"] },
    ])
  })

  it("leaves the credential transport-free when none were recorded", async () => {
    get.mockResolvedValueOnce(fakeAssertionCredential())
    await new BrowserPasskeyCeremony(timing).assert({ ...request, credentialIds: ["Y3JlZC0x"] })
    const { publicKey } = get.mock.calls[0]![0] as CredentialRequestOptions
    expect(publicKey!.allowCredentials![0]).not.toHaveProperty("transports")
  })

  it("queues behind a live ceremony instead of aborting it", async () => {
    let settleFirst!: (credential: unknown) => void
    get.mockImplementationOnce(() => new Promise((resolve) => (settleFirst = resolve)))
    get.mockResolvedValueOnce(fakeAssertionCredential("cred-2"))

    const ceremony = new BrowserPasskeyCeremony(timing)
    const first = ceremony.assert(request)
    const second = ceremony.assert(request)

    // The second ceremony must not have reached the browser while the first holds the tab.
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(get).toHaveBeenCalledTimes(1)

    settleFirst(fakeAssertionCredential("cred-1"))
    expect((await first).credentialId).toBe("cred-1")
    expect((await second).credentialId).toBe("cred-2")
  })

  it("evicts a wedged holder so the next ceremony can run", async () => {
    get.mockImplementationOnce(wedged())
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const ceremony = new BrowserPasskeyCeremony(timing)
    const stuck = ceremony.assert(request)
    stuck.catch(() => {})

    const result = await ceremony.assert(request)
    expect(result.credentialId).toBe("cred-1")
    await expect(stuck).rejects.toThrow(/evicted/)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("proceeds when a wedged holder ignores its abort", async () => {
    get.mockImplementationOnce(() => new Promise(() => {}))
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const ceremony = new BrowserPasskeyCeremony(timing)
    void ceremony.assert(request).catch(() => {})

    expect((await ceremony.assert(request)).credentialId).toBe("cred-1")
  })

  it("retries while the browser still reports a pending request", async () => {
    get.mockRejectedValueOnce(pendingError())
    get.mockRejectedValueOnce(pendingError())
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const result = await new BrowserPasskeyCeremony(timing).assert(request)
    expect(result.credentialId).toBe("cred-1")
    expect(get).toHaveBeenCalledTimes(3)
  })

  it("asks for a reload once the retries are exhausted", async () => {
    get.mockRejectedValue(pendingError())

    await expect(new BrowserPasskeyCeremony(timing).assert(request)).rejects.toThrow(/reload/i)
    expect(get).toHaveBeenCalledTimes(timing.pendingRetryDelaysMs.length + 1)
  })

  it("does not retry other errors", async () => {
    get.mockRejectedValueOnce(new DOMException("The operation was aborted.", "NotAllowedError"))

    await expect(new BrowserPasskeyCeremony(timing).assert(request)).rejects.toThrow(/aborted/)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it("holds a ceremony until the document is focused", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false)
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const pending = new BrowserPasskeyCeremony(timing).assert(request)
    await new Promise((resolve) => setTimeout(resolve, 2))
    expect(get).not.toHaveBeenCalled()

    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    window.dispatchEvent(new Event("focus"))
    expect((await pending).credentialId).toBe("cred-1")
  })
})

describe("decodePrfSlot", () => {
  const bytes = (n: number) => new Uint8Array(n).fill(7)

  it("decodes each slot independently", () => {
    const results = { first: bytes(32).buffer, second: bytes(32) }
    expect(decodePrfSlot(results, "first")).toHaveLength(32)
    expect(decodePrfSlot(results, "second")).toHaveLength(32)
    expect(decodePrfSlot({ first: bytes(32) }, "second")).toBeUndefined()
    expect(decodePrfSlot(undefined, "first")).toBeUndefined()
  })

  it("treats any length but 32 bytes as an absent slot", () => {
    for (const n of [0, 1, 31, 33]) {
      expect(decodePrfSlot({ first: bytes(n), second: bytes(n) }, "first")).toBeUndefined()
      expect(decodePrfSlot({ first: bytes(n), second: bytes(n) }, "second")).toBeUndefined()
    }
  })

  it("treats an explicit null as an absent slot, which is what a key with no PRF returns", () => {
    // The shape iOS reports for a fingerprint key: the slot is present and empty.
    expect(decodePrfSlot({ first: null, second: null }, "first")).toBeUndefined()
    expect(decodePrfSlot({ first: null }, "first")).toBeUndefined()
    expect(decodePrfSlot({ first: null, second: bytes(32) }, "second")).toHaveLength(32)
  })
})

describe("BrowserPasskeyCeremony create", () => {
  const create = vi.fn()

  beforeEach(() => {
    create.mockReset()
    Object.defineProperty(navigator, "credentials", {
      value: { get: vi.fn(), create },
      configurable: true,
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
  })

  /** A credential whose response carries the extras a case needs (transports, or none). */
  async function stubCreate(
    response: Record<string, unknown> = {},
    request: Record<string, unknown> = {},
    getClientExtensionResults: () => Record<string, unknown> = () => ({}),
  ) {
    const { p256 } = await import("@noble/curves/p256")
    const raw = p256.getPublicKey(p256.utils.randomPrivateKey(), false)
    const spkiHeader = hexToBytes("3059301306072a8648ce3d020106082a8648ce3d030107034200")
    const spki = new Uint8Array(spkiHeader.length + raw.length)
    spki.set(spkiHeader)
    spki.set(raw, spkiHeader.length)
    // rpIdHash(32) + flags(1) + counter(4) + AAGUID(16) + credential id length(2).
    const authData = new Uint8Array(37 + 16 + 2)
    authData[32] = 0x40 | 0x08 // attested credential data present, backup eligible
    authData.set(hexToBytes("fbfc3007154e4ecc8c0b6e020557d7bd"), 37)
    create.mockResolvedValue({
      id: "cred-1",
      authenticatorAttachment: "cross-platform",
      getClientExtensionResults,
      response: {
        getPublicKeyAlgorithm: () => -7,
        getPublicKey: () => spki.buffer,
        getAuthenticatorData: () => authData.buffer,
        ...response,
      },
    })
    return new BrowserPasskeyCeremony(timing).create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
      prfSecondSalt: new Uint8Array(32),
      ...request,
    })
  }

  it("offers ES256 and nothing else, so no authenticator can mint a key the wallet refuses", async () => {
    await stubCreate()
    const sent = create.mock.calls.at(-1)![0].publicKey
    expect(sent.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }])
  })

  it("names the algorithm and the provider when a key is not ES256", async () => {
    // Only ES256 is offered, so anything else means the authenticator ignored the request. The
    // refusal has to say what it got and from whom, or the report cannot be acted on.
    await expect(stubCreate({ getPublicKeyAlgorithm: () => -257 })).rejects.toThrow(
      /algorithm -257 by fbfc3007-154e-4ecc-8c0b-6e020557d7bd, not ES256/,
    )
    await expect(
      stubCreate({ getPublicKeyAlgorithm: () => undefined, getAuthenticatorData: undefined }),
    ).rejects.toThrow(/algorithm undefined by unknown provider/)
  })

  it("reads the manager id and the backup flag from the authenticator data", async () => {
    const result = await stubCreate()
    expect(result.aaguid).toBe("fbfc3007-154e-4ecc-8c0b-6e020557d7bd")
    expect(result.backupEligible).toBe(true)
    expect(result.authenticatorAttachment).toBe("cross-platform")
  })

  it("passes the hints and the attachment filter through to the browser as given", async () => {
    // The driver decides these; this is the only place that proves what the browser receives.
    await stubCreate({}, { hints: ["client-device", "security-key"] })
    const sent = create.mock.calls.at(-1)![0].publicKey
    expect(sent.hints).toEqual(["client-device", "security-key"])
    expect(sent.authenticatorSelection.authenticatorAttachment).toBeUndefined()

    await stubCreate({}, { authenticatorAttachment: "cross-platform", hints: ["hybrid"] })
    const laptop = create.mock.calls.at(-1)![0].publicKey
    expect(laptop.hints).toEqual(["hybrid"])
    expect(laptop.authenticatorSelection.authenticatorAttachment).toBe("cross-platform")

    await stubCreate()
    const bare = create.mock.calls.at(-1)![0].publicKey
    expect(bare.hints).toBeUndefined()
    expect(bare.authenticatorSelection.authenticatorAttachment).toBeUndefined()
  })

  it("reads a key that answered with an empty slot as having answered with nothing", async () => {
    const result = await stubCreate({}, {}, () => ({ prf: { results: { first: null } } }))
    expect(result.prfFirst).toBeUndefined()
    expect(result.prfSecond).toBeUndefined()
  })

  it("reports the transports the browser lists", async () => {
    const result = await stubCreate({ getTransports: () => ["usb", "nfc"] })
    expect(result.transports).toEqual(["usb", "nfc"])
  })

  it("keeps an empty list, which is not the same as no answer", async () => {
    const result = await stubCreate({ getTransports: () => [] })
    expect(result.transports).toEqual([])
  })

  it("treats an absent or throwing getTransports as no answer", async () => {
    expect((await stubCreate()).transports).toBeUndefined()
    const threw = await stubCreate({
      getTransports: () => {
        throw new Error("not implemented")
      },
    })
    expect(threw.transports).toBeUndefined()
  })
})
