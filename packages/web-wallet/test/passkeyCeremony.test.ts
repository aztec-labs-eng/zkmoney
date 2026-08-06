import { beforeEach, describe, expect, it, vi } from "vitest"
import { BrowserPasskeyCeremony } from "../src/platform/auth/passkeyCeremony"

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

describe("BrowserPasskeyCeremony tab slot", () => {
  const get = vi.fn()

  beforeEach(() => {
    get.mockReset()
    Object.defineProperty(navigator, "credentials", {
      value: { get, create: vi.fn() },
      configurable: true,
    })
  })

  it("aborts a wedged request so the next ceremony can run", async () => {
    // First request never settles on its own (the Linux GPM PIN hang) — only an abort ends it.
    get.mockImplementationOnce(
      (options: CredentialRequestOptions) =>
        new Promise((_, reject) => {
          options.signal!.addEventListener("abort", () => reject(options.signal!.reason))
        }),
    )
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const ceremony = new BrowserPasskeyCeremony()
    const wedged = ceremony.assert(request)
    wedged.catch(() => {})

    const result = await ceremony.assert(request)
    expect(result.credentialId).toBe("cred-1")
    await expect(wedged).rejects.toThrow(/superseded/)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("retries once when the browser reports a pending request", async () => {
    get.mockRejectedValueOnce(new DOMException("A request is already pending.", "NotAllowedError"))
    get.mockResolvedValueOnce(fakeAssertionCredential())

    const result = await new BrowserPasskeyCeremony().assert(request)
    expect(result.credentialId).toBe("cred-1")
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("does not retry other errors", async () => {
    get.mockRejectedValueOnce(new DOMException("The operation was aborted.", "NotAllowedError"))

    await expect(new BrowserPasskeyCeremony().assert(request)).rejects.toThrow(/aborted/)
    expect(get).toHaveBeenCalledTimes(1)
  })
})
