import { describe, expect, it, vi } from "vitest"
import {
  analyticsEnabled,
  bindAnalyticsConsent,
  failureCode,
  fireEvent,
  lapTimer,
  reportId,
  requestAmountBucket,
  sessionId,
  viewportBucket,
} from "../src/lib/analytics"
import { resetDemoFlagForTests } from "../src/dev/demoFlag"
import { sendErrorReport } from "../src/errors/shareErrorReport"

/** Latches ?demo=<scenario> for the callback, then restores a clean flag. */
async function inDemoMode(run: () => void | Promise<void>): Promise<void> {
  window.history.replaceState({}, "", "/?demo=activity")
  resetDemoFlagForTests()
  try {
    await run()
  } finally {
    window.history.replaceState({}, "", "/")
    sessionStorage.removeItem("webwallet.demo")
    resetDemoFlagForTests()
  }
}

describe("fireEvent", () => {
  it("is a no-op without VITE_ZKMONEY_API_URL", () => {
    expect(() => fireEvent("onboarding_started", { has_claim_link: true })).not.toThrow()
  })
})

describe("sessionId", () => {
  it("persists a stable id in localStorage under the unchanged zkm_sid key", () => {
    localStorage.removeItem("zkm_sid")
    const id = sessionId()
    expect(localStorage.getItem("zkm_sid")).toBe(id)
    expect(sessionId()).toBe(id)
  })
})

describe("reportId", () => {
  it("is stable but never the analytics id — a report must not join the event stream", () => {
    localStorage.removeItem("zkm_rid")
    const id = reportId()
    expect(reportId()).toBe(id)
    expect(id).not.toBe(sessionId())
  })
})

// Private mode / quota exhaustion / disabled storage: the id helpers must degrade to a stable
// in-memory id instead of throwing into the wallet action that fired the event.
describe("storage-hostile environments", () => {
  it("ids stay stable and distinct when localStorage throws on every access", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError")
    })
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError")
    })
    try {
      bindAnalyticsConsent(() => true)
      expect(() => fireEvent("send_submitted", { flow: "send" })).not.toThrow()
      expect(sessionId()).toBe(sessionId())
      expect(reportId()).toBe(reportId())
      expect(reportId()).not.toBe(sessionId())
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
      bindAnalyticsConsent(() => false)
    }
  })

  it("read-only storage (writes throw) still yields a stable id", () => {
    localStorage.removeItem("zkm_sid")
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError")
    })
    try {
      expect(sessionId()).toBe(sessionId())
    } finally {
      setItem.mockRestore()
    }
  })
})

describe("viewportBucket", () => {
  it("maps widths to sm/md/lg", () => {
    const widths: [number, string][] = [
      [375, "sm"],
      [640, "sm"],
      [800, "md"],
      [1080, "md"],
      [1440, "lg"],
    ]
    for (const [width, bucket] of widths) {
      vi.stubGlobal("innerWidth", width)
      expect(viewportBucket()).toBe(bucket)
    }
    vi.unstubAllGlobals()
  })
})

describe("requestAmountBucket", () => {
  it("reports any-amount links as 'any' and buckets the rest", () => {
    expect(requestAmountBucket(0)).toBe("any")
    expect(requestAmountBucket(Number.NaN)).toBe("any")
    expect(requestAmountBucket(3)).toBe("<5")
    expect(requestAmountBucket(2000)).toBe(">=1k")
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

// Demo mode drives UI reviews and recordings off fixture data; none of it may reach PostHog or
// Postgres, even on an origin whose user granted consent.
describe("demo mode", () => {
  it("disables analytics regardless of consent", async () => {
    bindAnalyticsConsent(() => true)
    try {
      await inDemoMode(() => expect(analyticsEnabled()).toBe(false))
    } finally {
      bindAnalyticsConsent(() => false)
    }
  })

  it("fireEvent never fetches", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    bindAnalyticsConsent(() => true)
    try {
      await inDemoMode(() => {
        fireEvent("send_submitted", { flow: "send" })
        expect(fetchSpy).not.toHaveBeenCalled()
      })
    } finally {
      bindAnalyticsConsent(() => false)
      fetchSpy.mockRestore()
    }
  })

  it("sendErrorReport stubs a success without posting", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    try {
      await inDemoMode(async () => {
        await expect(
          sendErrorReport({ title: "Demo", message: "fixture error" }),
        ).resolves.toBe(true)
        expect(fetchSpy).not.toHaveBeenCalled()
      })
    } finally {
      fetchSpy.mockRestore()
    }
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
