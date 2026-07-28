import { afterEach, describe, expect, it, vi } from "vitest"

// resolveCreateError → providerSteering → mskPrf imports Fr at load; stub it.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    static fromBufferReduce(_buf: Buffer | Uint8Array): Fr {
      return new Fr()
    }
  }
  return { Fr }
})

import { PasskeyCreateError } from "../../src/platform/passkey/passkeyCreateError"
import { logUnknownProvider, resolveCreateError } from "../../src/onboarding/resolveCreateError"

const BITWARDEN = "d548826e-79b4-db40-a3d8-11116f7e8349"
const UNKNOWN = "ffffffff-ffff-ffff-ffff-ffffffffffff"

describe("resolveCreateError", () => {
  it("maps a PasskeyCreateError to kind-specific steering copy", () => {
    const out = resolveCreateError(
      new PasskeyCreateError("unsupported-provider", { aaguid: BITWARDEN }),
      "Account creation failed",
    )
    expect(out.kind).toBe("message")
    if (out.kind === "message") {
      expect(out.text).toContain("Bitwarden")
      expect(out.text).toContain("iCloud Keychain")
    }
  })

  it("maps kind:'unexpected' to safe generic copy — never the raw internal string", () => {
    const out = resolveCreateError(
      new PasskeyCreateError("unexpected", { credentialId: "cred-xyz", cause: new Error("CBOR boom") }),
      "Account creation failed",
    )
    expect(out.kind).toBe("message")
    if (out.kind === "message") {
      expect(out.text.toLowerCase()).toContain("try again")
      expect(out.text).not.toContain("PasskeyCreateError")
      expect(out.text).not.toContain("CBOR")
      expect(out.text).not.toContain("cred-xyz")
    }
  })

  it("treats a cancelled passkey sheet as silent (no error copy)", () => {
    expect(resolveCreateError(new Error("UserCancelled"), "Account creation failed")).toEqual({
      kind: "silent",
    })
    // Case-insensitive — matches the login/recover /cancel/i passthrough.
    expect(resolveCreateError(new Error("The operation was cancelled"), "fallback")).toEqual({
      kind: "silent",
    })
  })

  it("preserves a user-actionable plain error message verbatim (NOT genericized)", () => {
    const msg = "iOS 18 or later is required to create a wallet."
    expect(resolveCreateError(new Error(msg), "Account creation failed")).toEqual({
      kind: "message",
      text: msg,
    })
  })

  it("preserves the tag-claim error message (still a passthrough, not a switch steer)", () => {
    const msg = "Could not find an available tag"
    expect(resolveCreateError(new Error(msg), "Could not claim your tag")).toEqual({
      kind: "message",
      text: msg,
    })
  })

  it("surfaces a non-Error thrown string verbatim (native JSI/bb rejects with strings)", () => {
    expect(resolveCreateError("a string blew up", "Could not claim your tag")).toEqual({
      kind: "message",
      text: "a string blew up",
    })
  })

  it("falls back to the caller's fallback when the throw carries no message", () => {
    expect(resolveCreateError(null, "Could not claim your tag")).toEqual({
      kind: "message",
      text: "Could not claim your tag",
    })
  })
})

describe("logUnknownProvider", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  afterEach(() => {
    warnSpy?.mockRestore()
  })

  it("logs an UNMAPPED AAGUID device-local — and never the credentialId", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    logUnknownProvider(
      new PasskeyCreateError("unsupported-provider", { aaguid: UNKNOWN, credentialId: "cred-secret" }),
    )
    expect(warnSpy).toHaveBeenCalledTimes(1)
    const logged = warnSpy.mock.calls[0].join(" ")
    expect(logged).toContain(UNKNOWN)
    expect(logged).not.toContain("cred-secret")
  })

  it("does NOT log a mapped (nameable) provider AAGUID", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    logUnknownProvider(new PasskeyCreateError("unsupported-provider", { aaguid: BITWARDEN }))
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it("does NOT log for a non-PasskeyCreateError or an aaguid-less error", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    logUnknownProvider(new Error("UserCancelled"))
    logUnknownProvider(new PasskeyCreateError("no-prf"))
    expect(warnSpy).not.toHaveBeenCalled()
  })
})
