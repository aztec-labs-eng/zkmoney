import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
})
