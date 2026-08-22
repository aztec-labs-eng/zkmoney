import { describe, expect, it, vi } from "vitest"
import {
  analyticsEnabled,
  bindAnalyticsConsent,
  failureCode,
  fireEvent,
  lapTimer,
} from "../src/lib/analytics"

describe("fireEvent", () => {
  it("is a no-op without VITE_ZKMONEY_API_URL", () => {
    expect(() => fireEvent("onboarding_started", { has_claim_link: true })).not.toThrow()
  })
})

describe("consent gate", () => {
  it("fails closed before any consent getter is bound", () => {
    expect(analyticsEnabled()).toBe(false)
  })

  it("stays disabled when the bound getter denies", () => {
    bindAnalyticsConsent(() => false)
    expect(analyticsEnabled()).toBe(false)
  })

  it("still requires the URL even with consent granted", () => {
    bindAnalyticsConsent(() => true)
    expect(analyticsEnabled()).toBe(false)
  })
})

describe("failureCode", () => {
  it("labels a taken tag without echoing the tag", () => {
    expect(failureCode(new Error("@honktheg00se is already taken"))).toBe("tag_taken")
  })

  // The dangerous shapes: a tag may contain hyphens, and the verification errors carry a bare wire
  // name beside the account address with no @ anywhere. Both must reduce to a label.
  it("labels a hyphenated tag without echoing the tag", () => {
    expect(failureCode(new Error("@alice-bob is already taken"))).toBe("tag_taken")
  })

  it("labels a registry mismatch without echoing the wire name or addresses", () => {
    const leak = "userSignup landed but Registry resolves alice-bob.zk.money to 0xdead, not 0xbeef"
    expect(failureCode(new Error(leak))).toBe("registry_mismatch")
  })

  it("labels a missing r1 key without echoing the account", () => {
    const leak = "userSignup landed for alice-bob.zk.money but no r1 key was installed on 0xbeef"
    expect(failureCode(new Error(leak))).toBe("key_not_installed")
  })

  it("degrades an unrecognised message to unknown rather than passing it through", () => {
    expect(failureCode(new Error("@alice-bob.zk.money exploded at 0xbeef"))).toBe("unknown")
  })

  it("accepts non-Error throws", () => {
    expect(failureCode("Google sign-in was cancelled")).toBe("signin_cancelled")
  })
})

describe("lapTimer", () => {
  it("measures from creation to the first call, then between calls", () => {
    const now = vi.spyOn(performance, "now")
    now.mockReturnValueOnce(1000) // created
    const lap = lapTimer()
    now.mockReturnValueOnce(1250)
    expect(lap()).toBe(250)
    now.mockReturnValueOnce(1400)
    expect(lap()).toBe(150)
    now.mockRestore()
  })
})
