// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import {
  BrowserPasskeyCeremony,
  DEFAULT_CEREMONY_TIMING,
} from "../../src/ceremony/passkeyCeremony.js"
import {
  DeviceBoundPasskeyError,
  IncompleteCreationError,
  LaptopPasskeyRefusedError,
  NoPrfError,
  PhoneRequiredError,
  RelatedOriginPasskeyError,
  SingleSaltProviderError,
  UnsupportedProviderError,
  isExtensionPasskeyError,
  markPasskeyWritten,
  passkeyWritten,
} from "../../src/refusals/passkeyErrors.js"
import { bitwardenLineFor } from "../../src/refusals/refusalCopy.js"
import { WINDOWS_HELLO, localManagersClause } from "../../src/rules/passkeyProviders.js"
import { MACOS_APPLE_PRF_FLOOR } from "../../src/browser/userAgentInfo.js"

const BITWARDEN_FRAME =
  "CredentialsContainer.<anonymous> (chrome-extension://nngceckbapebfimnlniiiahkandclblb/content/fido2-page-script.js:1259:27)"
const PAGE_FRAME = "select (https://launch.zk.money/app.js:1:1)"

const thrownAt = (error: Error, frame: string) => {
  error.stack = `${error.name}: ${error.message}\n    at ${frame}`
  return error
}

describe("the laptop's own route refusals", () => {
  const managers = ["apple", "gpm"] as const

  it("says why Apple Passwords was refused and names the way out", () => {
    const apple = new LaptopPasskeyRefusedError("apple", ["gpm", "1password"])
    expect(apple.name).toBe("LaptopPasskeyRefusedError")
    expect(apple.kind).toBe("apple")
    expect(apple.message).toContain(MACOS_APPLE_PRF_FLOOR)
    expect(apple.message).not.toMatch(/15\.7\.5|26\.4\.1/)
    expect(apple.appleRefusedHere).toBe(true)
    expect(apple.message).toContain(localManagersClause(["gpm", "1password"]))
    expect(apple.message).not.toMatch(/choose Apple Passwords/)
    const withdrawn = new LaptopPasskeyRefusedError("apple", ["gpm"], { appleWithdrawn: true })
    expect(withdrawn.message).not.toContain(MACOS_APPLE_PRF_FLOOR)
    expect(withdrawn.appleRefusedHere).toBe(false)
    expect(new LaptopPasskeyRefusedError("unnamed", ["gpm"]).appleRefusedHere).toBe(false)
  })

  it("explains an unnamed or off-route answer, naming the managers", () => {
    const unnamed = new LaptopPasskeyRefusedError("unnamed", managers)
    expect(unnamed.message).toContain(localManagersClause(managers))
    expect(unnamed.message).not.toMatch(/15\.7\.5|26\.4\.1/)
    const notLocal = new LaptopPasskeyRefusedError("not-local", managers)
    expect(notLocal.message).toContain(localManagersClause(managers))
    expect(notLocal.message).not.toBe(unnamed.message)
    expect(passkeyWritten(markPasskeyWritten(notLocal))).toBe(true)
  })

  it("gives the existing refusals a local-route message built from the managers", () => {
    const local = { localManagers: managers }
    const localRoute = new UnsupportedProviderError("manager", {
      providerName: WINDOWS_HELLO,
      ...local,
    })
    expect(localRoute.providerName).toBe(WINDOWS_HELLO)
    expect(localRoute.message).toContain(localManagersClause(managers))
    const phoneRoute = new UnsupportedProviderError("manager", { providerName: WINDOWS_HELLO })
    expect(phoneRoute.message).not.toContain(localManagersClause(managers))
    expect(phoneRoute.message).not.toBe(localRoute.message)
    for (const Refusal of [DeviceBoundPasskeyError, NoPrfError, SingleSaltProviderError]) {
      expect(new Refusal(local).message).toContain(localManagersClause(managers))
      expect(new Refusal().message).not.toContain("use your phone instead")
    }
    const unreported = new PhoneRequiredError(local)
    expect(unreported.message).toContain(localManagersClause(managers))
    expect(unreported.message).not.toContain("skip any offer")
    expect(new PhoneRequiredError({ ceremony: "create" }).message).not.toBe(unreported.message)
  })

  it("words a mislabelled creation apart from another credential's answer", () => {
    const mislabelled = new IncompleteCreationError()
    expect(mislabelled.kind).toBe("mislabelled")
    const other = new IncompleteCreationError("other-credential")
    expect(other.kind).toBe("other-credential")
    expect(other.message).not.toContain("Safari")
    expect(other.message).not.toBe(mislabelled.message)
    expect(other.name).toBe(mislabelled.name)
  })

  it("sends an unverified creation to the phone without naming a browser", () => {
    const unverified = new IncompleteCreationError("unverified")
    expect(unverified.kind).toBe("unverified")
    expect(unverified.message).not.toMatch(/Safari|Chrome|Firefox/)
    expect(unverified.message).not.toMatch(/try again/i)
  })
})

describe("the line a refusal adds after its message", () => {
  const host = "wallet.test.zk.money"
  const advice = bitwardenLineFor(host)

  it("names the exact host to exclude", () => {
    expect(advice).toContain(host)
  })

  it("follows the phone refusal in each of its forms, changing nothing else", () => {
    for (const options of [
      { ceremony: "create" as const },
      { ceremony: "create" as const, providerName: "Bitwarden" },
      { localManagers: ["apple", "gpm"] as const },
    ]) {
      const plain = new PhoneRequiredError(options)
      const advised = new PhoneRequiredError({ ...options, advice })
      expect(advised).toBeInstanceOf(PhoneRequiredError)
      expect(advised.name).toBe("PhoneRequiredError")
      expect(advised.providerName).toBe(plain.providerName)
      expect(advised.message).toBe([plain.message, advice].join(" "))
    }
  })

  it("follows the unsupported-provider refusal on this computer's route and the others", () => {
    const bitwarden = { providerName: "Bitwarden", keyOfferable: true }
    const localManagers = ["apple", "gpm"] as const
    const local = new UnsupportedProviderError("manager", { ...bitwarden, localManagers, advice })
    const plain = new UnsupportedProviderError("manager", { ...bitwarden, advice })
    const localBase = new UnsupportedProviderError("manager", { ...bitwarden, localManagers })
    const plainBase = new UnsupportedProviderError("manager", bitwarden)
    expect(local.message).toBe([localBase.message, advice].join(" "))
    expect(plain.message).toBe([plainBase.message, advice].join(" "))
    expect(localBase.message).toContain(localManagersClause(localManagers))
    for (const err of [local, plain]) {
      expect(err).toBeInstanceOf(UnsupportedProviderError)
      expect(err).toMatchObject({
        name: "UnsupportedProviderError",
        kind: "manager",
        providerName: "Bitwarden",
      })
    }
    expect(new UnsupportedProviderError("manager", { providerName: "Bitwarden" }).message).not.toBe(
      plainBase.message,
    )
  })
})

describe("isExtensionPasskeyError", () => {
  it.each([
    ["Something went wrong.", BITWARDEN_FRAME],
    ["Unexpected failure", "get@moz-extension://0b6d2f3c/content/fido2-page-script.js:12:3"],
    ["", "get@safari-web-extension://0B6D2F3C/content/fido2-page-script.js:12:3"],
  ])("matches a plain Error %j thrown by an extension script", (message, frame) => {
    expect(isExtensionPasskeyError(thrownAt(new Error(message), frame))).toBe(true)
  })

  it.each([
    ["a page error", thrownAt(new Error("x"), PAGE_FRAME)],
    ["a page error naming an extension", thrownAt(new Error("chrome-extension://x"), PAGE_FRAME)],
    ["a DOMException", thrownAt(new DOMException("x", "NotAllowedError"), BITWARDEN_FRAME)],
    ["a policy refusal", thrownAt(new RelatedOriginPasskeyError(), BITWARDEN_FRAME)],
    ["a value with no stack", { name: "Error", message: "x" }],
  ])("rejects %s", (_, error) => {
    expect(isExtensionPasskeyError(error)).toBe(false)
  })

  it("still matches after the ceremony rejects with the extension's error", async () => {
    const thrown = thrownAt(new Error("Something went wrong."), BITWARDEN_FRAME)
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { get: vi.fn().mockRejectedValue(thrown) },
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    const ceremony = new BrowserPasskeyCeremony(DEFAULT_CEREMONY_TIMING)
    const error = await ceremony
      .assert({ rpId: "localhost", challenge: new Uint8Array(32) })
      .catch((e) => e)
    expect(error).toBe(thrown)
    expect(isExtensionPasskeyError(error)).toBe(true)
  })
})

describe("the written mark", () => {
  it("marks an error and gives it back, and reads it on the error or its cause", () => {
    const refusal = new RelatedOriginPasskeyError()
    expect(markPasskeyWritten(refusal)).toBe(refusal)
    expect(passkeyWritten(refusal)).toBe(true)
    expect(passkeyWritten(new Error("wrapped", { cause: refusal }))).toBe(true)
    const browser = new DOMException("Dismissed", "NotAllowedError")
    expect(passkeyWritten(markPasskeyWritten(browser))).toBe(true)
  })

  it("marks nothing by default, and never a value that is not an object", () => {
    expect(passkeyWritten(new RelatedOriginPasskeyError())).toBe(false)
    expect(passkeyWritten(new Error("plain", { cause: new Error("plain too") }))).toBe(false)
    expect(passkeyWritten(undefined)).toBe(false)
    expect(passkeyWritten("NotAllowedError")).toBe(false)
    expect(markPasskeyWritten("x")).toBe("x")
  })
})
