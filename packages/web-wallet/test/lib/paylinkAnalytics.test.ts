/**
 * Paylink lifecycle analytics: the consent-gated /paylink-events emitter.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import { testDemo } from "../support/demo"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { paylinkPh } from "@obsidion/front-core"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

const ROLLUP = "0x" + "ab".repeat(20)
const KEY = new Fr(0x11)

const PAYLOAD = {
  stage: "created",
  flavor: "direct",
  amount_bucket: "<10",
  paylink_ph: "ab".repeat(32),
} as const

/** A page load's analytics over modules imported now, which read the API URL afresh. */
async function pageAnalytics() {
  const { createAnalytics } = await import("../../src/lib/analytics")
  const { captureLanding } = await import("../../src/lib/trafficSource")
  return createAnalytics(captureLanding(Date.now()), testDemo())
}

describe("firePaylinkEvent", () => {
  it("does not fetch without consent, or without a URL", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    // URL set, consent denied.
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    let a = await pageAnalytics()
    a.bindConsent(() => false)
    a.firePaylinkEvent(PAYLOAD)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Consent granted, URL unset. Stubbed empty rather than unstubbed: a developer's .env.local
    // may supply the URL, which would make this pass locally for the wrong reason.
    vi.stubEnv("VITE_ZKMONEY_API_URL", "")
    vi.resetModules()
    a = await pageAnalytics()
    a.bindConsent(() => true)
    a.firePaylinkEvent(PAYLOAD)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("posts EXACTLY the allowlisted keys to /paylink-events", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetchSpy)
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    const a = await pageAnalytics()
    a.bindConsent(() => true)

    a.firePaylinkEvent(PAYLOAD)

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe("https://api.test/paylink-events")
    expect(init.keepalive).toBe(true)
    const body = JSON.parse(init.body)
    expect(Object.keys(body).sort()).toEqual([
      "amount_bucket",
      "app_version",
      "flavor",
      "paylink_ph",
      "stage",
    ])
    expect(body.stage).toBe("created")
    expect(body.flavor).toBe("direct")
    expect(body.amount_bucket).toBe("<10")
    expect(body.paylink_ph).toMatch(/^[0-9a-f]{64}$/)
  })

  it("sends only the hash — never the secret or rollup address", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetchSpy)
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    const a = await pageAnalytics()
    a.bindConsent(() => true)

    const ph = await paylinkPh({ rollupAddress: ROLLUP, secret: KEY })
    a.firePaylinkEvent({ stage: "created", flavor: "direct", amount_bucket: "<10", paylink_ph: ph })

    const [, init] = fetchSpy.mock.calls[0]
    const wire = (init.body as string).toLowerCase()
    expect(wire).not.toContain(Buffer.from(KEY.toBuffer()).toString("hex"))
    expect(wire).not.toContain(ROLLUP.slice(2))
    expect(wire).toContain(ph)
  })

  it("never throws or leaves an unhandled rejection", async () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    const a = await pageAnalytics()
    a.bindConsent(() => true)

    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("sync boom")
      }),
    )
    expect(() => a.firePaylinkEvent(PAYLOAD)).not.toThrow()

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("async boom")))
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    expect(() => a.firePaylinkEvent(PAYLOAD)).not.toThrow()
    await new Promise((r) => setTimeout(r, 10))
    process.off("unhandledRejection", unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })
})
