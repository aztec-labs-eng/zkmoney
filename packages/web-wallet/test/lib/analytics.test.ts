import { describe, expect, it, vi } from "vitest"
import { createAnalytics, viewportBucket } from "../../src/lib/analytics"
import { captureLanding } from "../../src/lib/trafficSource"
import { sendErrorReport } from "../../src/errors/shareErrorReport"

/** The page's demo switch, which {@link inDemoMode} turns on. */
let demoOn = false
const pageDemo = { active: () => demoOn }

/** A page load's analytics. */
const pageAnalytics = () => createAnalytics(captureLanding(Date.now()), pageDemo)

/** Runs the callback with the page in demo mode. */
async function inDemoMode(run: () => void | Promise<void>): Promise<void> {
  demoOn = true
  try {
    await run()
  } finally {
    demoOn = false
  }
}

// The base id (zkm_bid) is the only persisted analytics key; both wire ids derive from it one-way.
// The derivation is a public contract — ULT-741 support tooling recomputes it from a voluntarily
// revealed base id — so the pinned vectors below must never drift.
describe("base metrics identifier", () => {
  const KNOWN_BASE = "00000000-0000-0000-0000-000000000000"
  const KNOWN_SID = "9baf9664-2942-43ed-9000-190ff73c517f"
  const KNOWN_RID = "662de243-a6e5-4208-93ab-573d69965563"

  /** Runs with a fixed base id in localStorage, then restores whatever was there. */
  function withBase(base: string, run: () => void): void {
    const prior = localStorage.getItem("zkm_bid")
    localStorage.setItem("zkm_bid", base)
    try {
      run()
    } finally {
      if (prior === null) localStorage.removeItem("zkm_bid")
      else localStorage.setItem("zkm_bid", prior)
    }
  }

  it("derives both wire ids from the base id (pinned vectors)", () => {
    const analytics = pageAnalytics()
    withBase(KNOWN_BASE, () => {
      expect(analytics.sessionId()).toBe(KNOWN_SID)
      expect(analytics.reportId()).toBe(KNOWN_RID)
    })
  })

  it("baseMetricsId returns the persisted base itself, minting one when absent", () => {
    const analytics = pageAnalytics()
    withBase(KNOWN_BASE, () => expect(analytics.baseMetricsId()).toBe(KNOWN_BASE))
    localStorage.removeItem("zkm_bid")
    try {
      const minted = analytics.baseMetricsId()
      expect(minted).toBe(localStorage.getItem("zkm_bid"))
      expect(minted).not.toBe(analytics.sessionId())
      expect(minted).not.toBe(analytics.reportId())
    } finally {
      localStorage.removeItem("zkm_bid")
    }
  })

  it("minting the base deletes the pre-base zkm_sid/zkm_rid keys and rotates the wire ids", () => {
    localStorage.removeItem("zkm_bid")
    localStorage.setItem("zkm_sid", "legacy-sid")
    localStorage.setItem("zkm_rid", "legacy-rid")
    const sid = pageAnalytics().sessionId()
    expect(localStorage.getItem("zkm_sid")).toBeNull()
    expect(localStorage.getItem("zkm_rid")).toBeNull()
    expect(localStorage.getItem("zkm_bid")).not.toBeNull()
    expect(sid).not.toBe("legacy-sid")
  })

  it("events and reports send only their own derived id", async () => {
    vi.resetModules()
    vi.stubEnv("VITE_ZKMONEY_API_URL", "/svc/usage")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
    localStorage.setItem("zkm_bid", KNOWN_BASE)
    try {
      const { createAnalytics: freshAnalytics } = await import("../../src/lib/analytics")
      const { captureLanding: freshLanding } = await import("../../src/lib/trafficSource")
      const analytics = freshAnalytics(freshLanding(Date.now()), pageDemo)
      analytics.bindConsent(() => true)
      analytics.fireEvent("send_submitted", { flow: "send" })
      const { sendErrorReport: freshSendErrorReport } = await import(
        "../../src/errors/shareErrorReport"
      )
      await expect(freshSendErrorReport({ title: "t", message: "m" }, analytics)).resolves.toBe(
        true,
      )
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      const bodies = fetchSpy.mock.calls.map(
        ([url, init]) => `${String(url)} ${String((init as RequestInit).body)}`,
      )
      for (const body of bodies) expect(body).not.toContain(KNOWN_BASE)
      expect(bodies[0]).toContain(KNOWN_SID)
      expect(bodies[0]).not.toContain(KNOWN_RID)
      expect(bodies[1]).toContain(KNOWN_RID)
      expect(bodies[1]).not.toContain(KNOWN_SID)
    } finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
      vi.resetModules()
      localStorage.removeItem("zkm_bid")
    }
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
    const analytics = pageAnalytics()
    try {
      analytics.bindConsent(() => true)
      expect(() => analytics.fireEvent("send_submitted", { flow: "send" })).not.toThrow()
      expect(analytics.sessionId()).toBe(analytics.sessionId())
      expect(analytics.reportId()).toBe(analytics.reportId())
      expect(analytics.reportId()).not.toBe(analytics.sessionId())
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })

  it("read-only storage (writes throw) still yields a stable id", () => {
    localStorage.removeItem("zkm_bid")
    const analytics = pageAnalytics()
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError")
    })
    try {
      expect(analytics.sessionId()).toBe(analytics.sessionId())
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

// Demo mode drives UI reviews and recordings off fixture data; none of it may reach PostHog or
// Postgres, even on an origin whose user granted consent.
describe("demo mode", () => {
  it("sendErrorReport stubs a success without posting", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    try {
      await inDemoMode(async () => {
        await expect(
          sendErrorReport({ title: "Demo", message: "fixture error" }, pageAnalytics()),
        ).resolves.toBe(true)
        expect(fetchSpy).not.toHaveBeenCalled()
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("reportLanding", () => {
  it("sends the same approved landing values at signup and login after a redirect", async () => {
    vi.resetModules()
    vi.stubEnv("VITE_ZKMONEY_API_URL", "/svc/usage")
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true } as Response))
    vi.stubGlobal("fetch", fetch)
    const referrer = vi.spyOn(document, "referrer", "get")
    try {
      const { createAnalytics, ATTRIBUTED_EVENTS } = await import("../../src/lib/analytics")
      const { captureLanding } = await import("../../src/lib/trafficSource")
      referrer.mockReturnValue("https://www.google.com/search?q=private")
      window.history.replaceState(
        null,
        "",
        "/?utm_source=x&utm_medium=paid&utm_campaign=welcome-back-dec26&utm_content=ad-video-a",
      )
      createAnalytics(captureLanding(0), pageDemo).reportLanding("signup")
      window.history.replaceState(null, "", "/onboarding")
      referrer.mockReturnValue("https://wallet.zk.money/")
      const analytics = createAnalytics(captureLanding(1), pageDemo)
      for (const event of ATTRIBUTED_EVENTS) {
        if (event !== "landing_viewed") analytics.fireOnboardingEvent(event)
      }
      const details = {
        channel: "none",
        source: "other",
        utm_medium: "paid",
        utm_campaign: "welcome-back-dec26",
        utm_content: "ad-video-a",
        referring_domain: "google.com",
      }
      const events = fetch.mock.calls.map(([, init]) => {
        expect(init.credentials).toBe("omit")
        const body = JSON.parse(String(init.body))
        expect(body).not.toHaveProperty("session_id")
        expect(body.props).toStrictEqual(
          body.event === "landing_viewed" ? { page: "signup", ...details } : details,
        )
        return body.event
      })
      expect(events).toEqual(
        expect.arrayContaining([
          "landing_viewed",
          "onboarding_started",
          "onboarding_create_attempted",
          "onboarding_account_created",
          "wallet_entered",
          "login_opened",
          "login_succeeded",
          "login_failed",
        ]),
      )
    } finally {
      referrer.mockRestore()
      window.history.replaceState(null, "", "/")
      localStorage.removeItem("webwallet.attribution")
      sessionStorage.removeItem("zkm.once.landing_viewed")
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it("reports the first landing page in a tab, once", async () => {
    vi.resetModules()
    vi.stubEnv("VITE_ZKMONEY_API_URL", "/svc/usage")
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true } as Response))
    vi.stubGlobal("fetch", fetch)
    sessionStorage.removeItem("zkm.once.landing_viewed")
    try {
      const { createAnalytics: freshAnalytics } = await import("../../src/lib/analytics")
      const { captureLanding: freshLanding } = await import("../../src/lib/trafficSource")
      const analytics = freshAnalytics(freshLanding(Date.now()), pageDemo)
      analytics.reportLanding("paylink")
      analytics.reportLanding("signup")
      expect(fetch).toHaveBeenCalledOnce()
      const [url, init] = fetch.mock.calls[0]!
      expect(url).toBe("/svc/usage/events")
      expect(JSON.parse(String(init.body))).toMatchObject({
        event: "landing_viewed",
        props: { page: "paylink" },
      })
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      vi.resetModules()
      sessionStorage.removeItem("zkm.once.landing_viewed")
    }
  })
})
