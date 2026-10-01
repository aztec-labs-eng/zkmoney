import { APPLE_ICLOUD_AAGUID, GPM_AAGUID } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FakePasskeyCeremony } from "../../passkey-web/test/support/fakePasskeyCeremony"
import { metricsBaseUrl, ping, pingOncePerVisit, resetPingDedupe } from "../src/lib/metrics"
import { sendCampaignErrorReport } from "../src/lib/errorReport"

function stubFetch() {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return Promise.resolve(new Response(null, { status: 204 }))
  })
  return calls
}

beforeEach(() => {
  resetPingDedupe()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("metricsBaseUrl", () => {
  it("lands non-production tiers in staging (paylink-web precedent)", () => {
    expect(metricsBaseUrl()).toBe("https://wallet.staging.zk.money/svc/usage")
  })

  it("requires the explicit production metrics target, independent of Vite build mode", () => {
    vi.stubEnv("DEV", false)
    vi.stubEnv("VITE_CAMPAIGN_ENV", "prod")
    expect(metricsBaseUrl()).toBe("https://wallet.staging.zk.money/svc/usage")
    vi.stubEnv("VITE_METRICS_ENVIRONMENT", "production")
    expect(metricsBaseUrl()).toBe("https://wallet.zk.money/svc/usage")
    vi.stubEnv("DEV", true)
    expect(metricsBaseUrl()).toBe("https://wallet.staging.zk.money/svc/usage")
  })

  it("honours the explicit override, trailing slash stripped", () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", "http://localhost:5173/svc/usage/")
    expect(metricsBaseUrl()).toBe("http://localhost:5173/svc/usage")
  })
})

describe("ping", () => {
  it("posts a CORS-simple, cookie-free, identifier-free body", () => {
    const calls = stubFetch()
    ping("campaign_reserved", { fee_waived: true })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://wallet.staging.zk.money/svc/usage/events")
    expect(calls[0].init.method).toBe("POST")
    expect(calls[0].init.credentials).toBe("omit")
    expect(calls[0].init.keepalive).toBe(true)
    expect(calls[0].init.headers).toEqual({ "content-type": "text/plain" })
    const body = JSON.parse(String(calls[0].init.body))
    expect(body).toEqual({
      event: "campaign_reserved",
      platform: "campaign-web",
      app_version: "1",
      props: { fee_waived: true },
    })
    // No id of any kind: the ping is countable, never joinable.
    expect(body.session_id).toBeUndefined()
  })

  it("sends a numeric prop as a number", () => {
    const calls = stubFetch()
    ping("passkey_ceremony", { outcome: "succeeded", os_major: 18 })
    expect(JSON.parse(String(calls[0].init.body)).props).toEqual({
      outcome: "succeeded",
      os_major: 18,
    })
  })

  it("never throws when fetch rejects or is unavailable", () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")))
    expect(() => ping("campaign_queue_viewed")).not.toThrow()
    vi.stubGlobal("fetch", () => {
      throw new Error("no fetch")
    })
    expect(() => ping("campaign_queue_viewed")).not.toThrow()
  })
})

describe("pingOncePerVisit", () => {
  it("dedupes per page load, per event name", () => {
    const calls = stubFetch()
    pingOncePerVisit("campaign_queue_viewed")
    pingOncePerVisit("campaign_queue_viewed")
    pingOncePerVisit("campaign_granted_seen")
    expect(calls.map((c) => JSON.parse(String(c.init.body)).event)).toEqual([
      "campaign_queue_viewed",
      "campaign_granted_seen",
    ])
  })

  it("dedupes per key where one event stands for several moments, and the reset clears both", () => {
    const calls = stubFetch()
    pingOncePerVisit("campaign_in_app_shown", { when: "up_front" }, "up_front")
    pingOncePerVisit("campaign_in_app_shown", { when: "up_front" }, "up_front")
    pingOncePerVisit("campaign_in_app_shown", { when: "after_override" }, "after_override")
    pingOncePerVisit("campaign_queue_viewed")
    resetPingDedupe()
    pingOncePerVisit("campaign_in_app_shown", { when: "up_front" }, "up_front")
    pingOncePerVisit("campaign_queue_viewed")
    expect(calls.map((c) => JSON.parse(String(c.init.body)).props.when)).toEqual([
      "up_front",
      "after_override",
      undefined,
      "up_front",
      undefined,
    ])
  })
})

describe("sendCampaignErrorReport", () => {
  it("posts the report with a campaign-local id, stable across reports", () => {
    const calls = stubFetch()
    const err = new Error("boom")
    sendCampaignErrorReport({ context: "campaign:reserve", title: "Reserve failed", error: err })
    sendCampaignErrorReport({ context: "campaign:push", title: "Push failed", error: "no key" })
    expect(calls).toHaveLength(2)
    const first = JSON.parse(String(calls[0].init.body))
    const second = JSON.parse(String(calls[1].init.body))
    expect(first).toMatchObject({
      title: "Reserve failed",
      message: "boom",
      context: "campaign:reserve",
      platform: "campaign-web",
      app_version: "1",
    })
    expect(first.detail).toContain("boom")
    expect(second).toMatchObject({ message: "no key", context: "campaign:push" })
    // One id for the report stream; it joins reports to each other, never to the event pings.
    expect(first.session_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.session_id).toBe(first.session_id)
  })

  describe("the device it says the report came from", () => {
    const IPHONE =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
    const CREATE = {
      rpId: "localhost",
      rpName: "test",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    }

    /** A fresh page load on an iPhone whose browser recorded `aaguid` on an earlier visit. */
    async function load(aaguid?: string) {
      vi.resetModules()
      vi.stubGlobal("navigator", { userAgent: IPHONE })
      const stored = new Map<string, string>()
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
      })
      const { PASSKEY_ENVIRONMENT_KEY } = await import("../src/lib/passkeyEnvironmentKey")
      const passkeyWeb = await import("@obsidion/passkey-web")
      stored.set(
        PASSKEY_ENVIRONMENT_KEY,
        JSON.stringify(
          passkeyWeb.buildPasskeyEnvironment({
            aaguid,
            posture: "phone",
            userAgent: passkeyWeb.parseUserAgent({ userAgent: IPHONE }),
          }),
        ),
      )
      const calls = stubFetch()
      const { passkeyTelemetry } = await import("../src/lib/passkeyTelemetry")
      const { sendCampaignErrorReport } = await import("../src/lib/errorReport")
      const reports = () => calls.filter(({ url }) => url.endsWith("/error-reports"))
      /** The report's body, posted before the call returns. */
      const send = (): string => {
        sendCampaignErrorReport({
          context: "campaign:reserve",
          title: "Reserve failed",
          error: "x",
        })
        expect(reports()).toHaveLength(1)
        return String(reports()[0].init.body)
      }
      return { passkeyTelemetry, send }
    }

    it("posts it in the same call, with no user agent or AAGUID", async () => {
      const { send } = await load(APPLE_ICLOUD_AAGUID)
      const body = send()
      expect(JSON.parse(body).env).toEqual({
        device_class: "phone",
        os: "ios",
        os_major: 18,
        browser: "safari",
        browser_major: 26,
        provider: "icloud_keychain",
      })
      expect(body).not.toContain(IPHONE)
      expect(body).not.toContain(APPLE_ICLOUD_AAGUID)
    })

    it("names the passkey this page created over the one recorded before", async () => {
      const { passkeyTelemetry, send } = await load(APPLE_ICLOUD_AAGUID)
      const fake = new FakePasskeyCeremony({
        aaguid: GPM_AAGUID,
        onRequest: passkeyTelemetry.requestHook,
      })
      await passkeyTelemetry.wrap(fake).create(CREATE)
      expect(JSON.parse(send()).env.provider).toBe("google_password_manager")
    })

    const UNNAMED = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"

    it("names an other provider this page created by its AAGUID", async () => {
      const { passkeyTelemetry, send } = await load(APPLE_ICLOUD_AAGUID)
      const fake = new FakePasskeyCeremony({
        aaguid: UNNAMED,
        onRequest: passkeyTelemetry.requestHook,
      })
      await passkeyTelemetry.wrap(fake).create(CREATE)
      expect(JSON.parse(send()).env).toMatchObject({ provider: "other", aaguid: UNNAMED })
    })

    it("sends no AAGUID for an other provider recorded on an earlier visit", async () => {
      const { send } = await load(UNNAMED)
      const env = JSON.parse(send()).env
      expect(env.provider).toBe("other")
      expect(env).not.toHaveProperty("aaguid")
    })

    it("names no provider when the earlier visit recorded none", async () => {
      const { send } = await load(undefined)
      expect(JSON.parse(send()).env.provider).toBe("unknown")
    })

    it("still posts the report, with no device, when the device cannot be read", async () => {
      const { passkeyTelemetry, send } = await load(APPLE_ICLOUD_AAGUID)
      vi.spyOn(passkeyTelemetry, "snapshot").mockImplementation(() => {
        throw new Error("no environment")
      })
      const body = JSON.parse(send())
      expect(body).toMatchObject({
        title: "Reserve failed",
        message: "x",
        context: "campaign:reserve",
        platform: "campaign-web",
        app_version: "1",
      })
      expect(body).not.toHaveProperty("env")
    })
  })
})
