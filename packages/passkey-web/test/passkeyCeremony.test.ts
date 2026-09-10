// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { hexToBytes } from "../src/ceremony/bytes.js"
import {
  BrowserPasskeyCeremony,
  type CeremonyTiming,
  DEFAULT_CEREMONY_TIMING,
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

  it("keeps retrying long enough for a phone session to be released", () => {
    // A sign-in's second assertion can follow the first by seconds while Chromium still holds the
    // first (hybrid) request; the backoff has to outlast that teardown.
    const total = DEFAULT_CEREMONY_TIMING.pendingRetryDelaysMs.reduce((a, b) => a + b, 0)
    expect(total).toBeGreaterThanOrEqual(9_000)
    expect(total).toBeLessThanOrEqual(12_000)
  })

  it("the caller's signal ends the retries between attempts", async () => {
    const controller = new AbortController()
    get.mockImplementation(() => {
      if (get.mock.calls.length === 2) controller.abort()
      return Promise.reject(pendingError())
    })

    await expect(
      new BrowserPasskeyCeremony(timing).assert({ ...request, signal: controller.signal }),
    ).rejects.toThrow(/abort/i)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("the caller's signal closes an issued sheet", async () => {
    const controller = new AbortController()
    get.mockImplementation(wedged())

    const asserting = new BrowserPasskeyCeremony(timing).assert({
      ...request,
      signal: controller.signal,
    })
    await new Promise((r) => setTimeout(r, 5))
    controller.abort(new DOMException("the user cancelled", "AbortError"))
    await expect(asserting).rejects.toThrow(/the user cancelled/)
  })

  it("a cancelled waiter evicts nobody and keeps its place for the ceremonies behind it", async () => {
    let abortedFirst = false
    get.mockImplementationOnce(
      (options: CredentialRequestOptions) =>
        new Promise((_, reject) => {
          options.signal!.addEventListener("abort", () => {
            abortedFirst = true
            reject(options.signal!.reason)
          })
        }),
    )
    get.mockResolvedValue(fakeAssertionCredential())

    const ceremony = new BrowserPasskeyCeremony(timing)
    const first = ceremony.assert(request).catch(() => {})
    const cancel = new AbortController()
    const second = ceremony.assert({ ...request, signal: cancel.signal })
    await new Promise((r) => setTimeout(r, 5))
    cancel.abort(new DOMException("the user cancelled", "AbortError"))
    await expect(second).rejects.toThrow(/the user cancelled/)

    // Past the cancelled waiter's would-be deadline, the holder is untouched.
    await new Promise((r) => setTimeout(r, timing.handoffWaitMs + timing.teardownWaitMs + 10))
    expect(abortedFirst).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)

    // The next ceremony still queues behind the holder and evicts it on its own deadline.
    expect((await ceremony.assert(request)).credentialId).toBe("cred-1")
    expect(abortedFirst).toBe(true)
    expect(get).toHaveBeenCalledTimes(2)
    await first
  })

  it("a cancel during the focus wait ends the ceremony without issuing", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false)
    const cancel = new AbortController()
    const pending = new BrowserPasskeyCeremony(timing).assert({
      ...request,
      signal: cancel.signal,
    })
    await new Promise((r) => setTimeout(r, 2))
    cancel.abort(new DOMException("the user cancelled", "AbortError"))
    await expect(pending).rejects.toThrow(/the user cancelled/)
    expect(get).not.toHaveBeenCalled()
  })

  it("a signal already aborted issues nothing", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      new BrowserPasskeyCeremony(timing).assert({ ...request, signal: controller.signal }),
    ).rejects.toThrow(/abort/i)
    expect(get).not.toHaveBeenCalled()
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
  async function stubCreate(response: Record<string, unknown> = {}) {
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
      getClientExtensionResults: () => ({}),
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
    })
  }

  it("reads the manager id and the backup flag from the authenticator data", async () => {
    const result = await stubCreate()
    expect(result.aaguid).toBe("fbfc3007-154e-4ecc-8c0b-6e020557d7bd")
    expect(result.backupEligible).toBe(true)
    expect(result.authenticatorAttachment).toBe("cross-platform")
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
