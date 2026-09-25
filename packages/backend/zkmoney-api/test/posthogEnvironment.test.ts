import { describe, expect, it, vi } from "vitest"
import { parseSeedArgs, posthogDestination, seedDestination } from "../src/posthog/environment.js"
import { PosthogForwarder, resolvePosthogConfig } from "../src/posthog/forwarder.js"

const keys = {
  POSTHOG_STAGING_API_KEY: "staging",
  POSTHOG_PRODUCTION_API_KEY: "production",
}

describe("PostHog environments", () => {
  it.each([undefined, "dev", "staging"])("selects staging for %s", (tier) => {
    expect(posthogDestination({ ...keys, OBSIDION_TIER: tier })).toMatchObject({
      apiKey: "staging",
      environment: "staging",
    })
  })

  it("requires the key for the selected environment", () => {
    expect(
      posthogDestination({
        OBSIDION_TIER: "prod",
        POSTHOG_STAGING_API_KEY: "staging",
      }),
    ).toBeNull()
    expect(posthogDestination({ POSTHOG_PRODUCTION_API_KEY: "production" })).toBeNull()
    expect(posthogDestination({ ...keys, OBSIDION_TIER: "prod" })).toMatchObject({
      apiKey: "production",
      environment: "production",
    })
  })

  it("rejects unknown deployment tiers and a shared project key", () => {
    expect(() => posthogDestination({ ...keys, OBSIDION_TIER: "prodd" })).toThrow(/OBSIDION_TIER/)
    expect(() =>
      posthogDestination({ POSTHOG_STAGING_API_KEY: "same", POSTHOG_PRODUCTION_API_KEY: "same" }),
    ).toThrow(/must differ/)
  })

  it("forwards events from the production database regardless of their timestamp", async () => {
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
    const config = resolvePosthogConfig({ ...keys, OBSIDION_TIER: "prod" })!
    const forwarder = new PosthogForwarder(config, fetchFn)
    const timestamp = "2020-01-01T00:00:00.000Z"
    forwarder.capture({ event: "pxe_boot_completed", distinctId: "device", timestamp })
    expect(forwarder.tryCapture({ event: "paylink_funnel", distinctId: "link", timestamp })).toBe(
      true,
    )
    await forwarder.flush()
    const body = JSON.parse(String(fetchFn.mock.calls[0][1].body))
    expect(body.api_key).toBe("production")
    expect(body.batch).toHaveLength(2)
    for (const event of body.batch) {
      expect(event.timestamp).toBe(timestamp)
      expect(event.properties.metrics_environment).toBe("production")
    }
  })

  it("uses the selected tier's host and treats blank keys as disabled", () => {
    expect(posthogDestination({ POSTHOG_STAGING_API_KEY: " " })).toBeNull()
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
        api_key: "staging",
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
      reset: false,
    })
    expect(parseSeedArgs(["--env", "staging", "--reset"]).reset).toBe(true)
  })

  it("requires the selected environment’s project ID", () => {
    const env = { POSTHOG_STAGING_PROJECT_ID: "12", POSTHOG_PERSONAL_API_KEY: "private" }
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
