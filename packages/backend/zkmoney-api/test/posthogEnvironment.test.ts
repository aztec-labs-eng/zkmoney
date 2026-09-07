import { describe, expect, it, vi } from "vitest"
import { parseSeedArgs, posthogDestination, seedDestination } from "../src/posthog/environment.js"
import { PosthogForwarder, resolvePosthogConfig } from "../src/posthog/forwarder.js"

const keys = {
  POSTHOG_API_KEY: "legacy-staging",
  POSTHOG_PRODUCTION_API_KEY: "production",
  POSTHOG_PRODUCTION_SINCE: "2026-09-01T00:00:00Z",
}

describe("PostHog environments", () => {
  it.each([undefined, "dev", "staging"])("keeps %s and existing history in staging", (tier) => {
    expect(posthogDestination({ ...keys, OBSIDION_TIER: tier })).toMatchObject({
      apiKey: "legacy-staging",
      environment: "staging",
    })
  })

  it("production never falls back to the legacy or explicit staging key", () => {
    expect(
      posthogDestination({
        OBSIDION_TIER: "prod",
        POSTHOG_API_KEY: "old",
        POSTHOG_STAGING_API_KEY: "staging",
      }),
    ).toBeNull()
    expect(posthogDestination({ ...keys, OBSIDION_TIER: "prod" })).toMatchObject({
      apiKey: "production",
      environment: "production",
    })
  })

  it("rejects unknown deployment tiers and a shared project key", () => {
    expect(() => posthogDestination({ ...keys, OBSIDION_TIER: "prodd" })).toThrow(/OBSIDION_TIER/)
    expect(() =>
      posthogDestination({ POSTHOG_API_KEY: "same", POSTHOG_PRODUCTION_API_KEY: "same" }),
    ).toThrow(/must differ/)
  })

  it("requires the production release cutoff", () => {
    expect(() =>
      posthogDestination({ ...keys, OBSIDION_TIER: "prod", POSTHOG_PRODUCTION_SINCE: undefined }),
    ).toThrow(/PRODUCTION_SINCE/)
  })

  it("excludes historical rows while consuming their cursors and retaining day-level exports", async () => {
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
    const config = resolvePosthogConfig({
      ...keys,
      OBSIDION_TIER: "prod",
      POSTHOG_PRODUCTION_SINCE: "2026-09-07T12:00:00Z",
    })!
    const forwarder = new PosthogForwarder(config, fetchFn)
    const event = { event: "paylink_funnel", distinctId: "link", timestamp: "2026-09-07T00:00:00Z" }
    expect(forwarder.tryCapture({ ...event, occurredAt: "2026-09-07T11:00:00Z" })).toBe(true)
    await forwarder.flush()
    expect(fetchFn).not.toHaveBeenCalled()
    expect(forwarder.tryCapture({ ...event, occurredAt: "2026-09-07T13:00:00Z" })).toBe(true)
    await forwarder.flush()
    const body = JSON.parse(String(fetchFn.mock.calls[0][1].body))
    expect(body.batch).toHaveLength(1)
    expect(body.batch[0].timestamp).toBe("2026-09-07T00:00:00Z")
    expect(body.batch[0]).not.toHaveProperty("occurredAt")
    expect(JSON.stringify(body)).not.toContain("13:00")
  })

  it("uses the selected tier's host and treats blank keys as disabled", () => {
    expect(posthogDestination({ POSTHOG_API_KEY: " " })).toBeNull()
    expect(
      posthogDestination({
        ...keys,
        OBSIDION_TIER: "prod",
        POSTHOG_PRODUCTION_HOST: "https://eu.i.posthog.com/",
      })?.host,
    ).toBe("https://eu.i.posthog.com")
  })

  it("sends the same event to separate projects with server-owned environment labels", async () => {
    const captured: unknown[] = []
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      captured.push(JSON.parse(String(init.body)))
      return { ok: true, status: 200 }
    })
    for (const tier of ["staging", "prod"]) {
      const config = resolvePosthogConfig({ ...keys, OBSIDION_TIER: tier })!
      const forwarder = new PosthogForwarder(config, fetchFn)
      forwarder.capture({
        event: "pxe_boot_completed",
        distinctId: "device",
        properties: { metrics_environment: "spoofed" },
      })
      await forwarder.flush()
    }
    expect(captured).toMatchObject([
      {
        api_key: "legacy-staging",
        batch: [{ properties: { metrics_environment: "staging", $geoip_disable: true } }],
      },
      {
        api_key: "production",
        batch: [{ properties: { metrics_environment: "production", $geoip_disable: true } }],
      },
    ])
  })
})

describe("dashboard target selection", () => {
  it("requires an explicit environment, including dry runs", () => {
    expect(() => parseSeedArgs(["--dry"])).toThrow(/required/)
    expect(() => parseSeedArgs(["--env", "prod"])).toThrow(/staging or production/)
    expect(() => parseSeedArgs(["--env", "staging", "--env", "production"])).toThrow(/repeated/)
    expect(parseSeedArgs(["--", "--env", "production", "--dry"])).toEqual({
      environment: "production",
      dry: true,
      prune: false,
    })
  })

  it("permits the old project ID only for staging", () => {
    const env = { POSTHOG_PROJECT_ID: "12", POSTHOG_PERSONAL_API_KEY: "private" }
    expect(seedDestination("staging", env).projectId).toBe("12")
    expect(() => seedDestination("production", env)).toThrow(/PRODUCTION_PROJECT_ID/)
    expect(
      seedDestination("production", { ...env, POSTHOG_PRODUCTION_PROJECT_ID: "34" }).projectId,
    ).toBe("34")
    expect(() =>
      seedDestination("production", { ...env, POSTHOG_PRODUCTION_PROJECT_ID: "12" }),
    ).toThrow(/must differ/)
  })
})
