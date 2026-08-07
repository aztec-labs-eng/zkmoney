/**
 * Paylink lifecycle analytics: on-device amount bucketing, domain-separated initHash hashing,
 * the consent-gated /paylink-events emitter, and the consent disclosure copy.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import {
  amountBucket,
  ANALYTICS_CONSENT_COPY,
  ANALYTICS_SETTINGS_COPY,
  paylinkPh,
} from "../src/lib/analytics"

const atomic = (human: string, decimals: number): bigint => {
  const [int, frac = ""] = human.split(".")
  return BigInt(int + frac.padEnd(decimals, "0"))
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe("amountBucket", () => {
  it("buckets on ladder boundaries in atomic units (6 decimals)", () => {
    expect(amountBucket(atomic("0", 6), 6)).toBe("<5")
    expect(amountBucket(atomic("4.99", 6), 6)).toBe("<5")
    expect(amountBucket(atomic("5", 6), 6)).toBe("<10")
    expect(amountBucket(atomic("9.999999", 6), 6)).toBe("<10")
    expect(amountBucket(atomic("49.999999", 6), 6)).toBe("<50")
    expect(amountBucket(atomic("99.999999", 6), 6)).toBe("<100")
    expect(amountBucket(atomic("499.99", 6), 6)).toBe("<500")
    expect(amountBucket(atomic("999.99", 6), 6)).toBe("<1k")
    expect(amountBucket(atomic("1000", 6), 6)).toBe(">=1k")
  })

  it("stays exact with 18 decimals beyond Number.MAX_SAFE_INTEGER", () => {
    // 999.999999999999999999 — float math would round this to 1000.
    expect(amountBucket(10n ** 21n - 1n, 18)).toBe("<1k")
    expect(amountBucket(10n ** 21n, 18)).toBe(">=1k")
    expect(amountBucket(atomic("4.999999999999999999", 18), 18)).toBe("<5")
  })
})

describe("paylinkPh", () => {
  const frLike = (fill: number) => ({ toBuffer: () => new Uint8Array(32).fill(fill) })

  it("is deterministic and 64 hex chars", async () => {
    const a = await paylinkPh(frLike(7))
    const b = await paylinkPh(frLike(7))
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it("differs for different initHash", async () => {
    expect(await paylinkPh(frLike(1))).not.toBe(await paylinkPh(frLike(2)))
  })

  it("is domain-separated from a bare SHA-256 of the initHash bytes", async () => {
    const bare = await crypto.subtle.digest("SHA-256", new Uint8Array(32).fill(7))
    const bareHex = [...new Uint8Array(bare)].map((b) => b.toString(16).padStart(2, "0")).join("")
    expect(await paylinkPh(frLike(7))).not.toBe(bareHex)
  })
})

const PAYLOAD = {
  stage: "created",
  flavor: "direct",
  amount_bucket: "<10",
  paylink_ph: "ab".repeat(32),
} as const

describe("firePaylinkEvent", () => {
  it("does not fetch without consent, or without a URL", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    // URL set, consent denied.
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    let a = await import("../src/lib/analytics")
    a.bindAnalyticsConsent(() => false)
    a.firePaylinkEvent(PAYLOAD)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Consent granted, URL unset. Stubbed empty rather than unstubbed: a developer's .env.local
    // may supply the URL, which would make this pass locally for the wrong reason.
    vi.stubEnv("VITE_ZKMONEY_API_URL", "")
    vi.resetModules()
    a = await import("../src/lib/analytics")
    a.bindAnalyticsConsent(() => true)
    a.firePaylinkEvent(PAYLOAD)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("posts EXACTLY the allowlisted keys to /paylink-events", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetchSpy)
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    const a = await import("../src/lib/analytics")
    a.bindAnalyticsConsent(() => true)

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

  it("never throws or leaves an unhandled rejection", async () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
    vi.resetModules()
    const a = await import("../src/lib/analytics")
    a.bindAnalyticsConsent(() => true)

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

describe("consent disclosure copy", () => {
  it("discloses ranged amount buckets instead of claiming amounts are never sent", () => {
    for (const copy of [ANALYTICS_CONSENT_COPY, ANALYTICS_SETTINGS_COPY]) {
      expect(copy).toMatch(/range/i)
      expect(copy).toMatch(/exact amounts/i)
      expect(copy).not.toMatch(/never addresses, tags, amounts/i)
    }
  })
})
