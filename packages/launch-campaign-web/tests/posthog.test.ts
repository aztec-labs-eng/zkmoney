import { afterEach, describe, expect, it, vi } from "vitest"
import { createPosthogFactsSender } from "../src/api/posthog"

const keys = {
  POSTHOG_STAGING_API_KEY: "staging",
  POSTHOG_PRODUCTION_API_KEY: "production",
}
afterEach(() => vi.unstubAllGlobals())

describe("campaign PostHog destinations", () => {
  it.each([undefined, "dev", "staging", "prod"])(
    "selects the destination for %s and preserves anonymous facts",
    async (tier) => {
      const fetchFn = vi.fn(async () => ({ ok: true }))
      vi.stubGlobal("fetch", fetchFn)
      const sender = createPosthogFactsSender({ ...keys, CAMPAIGN_ENV: tier })!
      await sender([
        {
          event: "campaign_signup",
          uuid: "00000000-0000-8000-8000-000000000001",
          timestamp: "2026-09-07T00:00:00.000Z",
          properties: { source: "direct", metrics_environment: "spoofed" },
        },
      ])
      const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toBe("https://us.i.posthog.com/batch/")
      expect(JSON.parse(String(init.body))).toEqual({
        api_key: tier === "prod" ? "production" : "staging",
        batch: [
          {
            event: "campaign_signup",
            uuid: "00000000-0000-8000-8000-000000000001",
            distinct_id: "campaign",
            timestamp: "2026-09-07T00:00:00.000Z",
            properties: {
              source: "direct",
              metrics_environment: tier === "prod" ? "production" : "staging",
              $process_person_profile: false,
              $process_person_profiles: false,
              $geoip_disable: true,
            },
          },
        ],
      })
    },
  )

  it("requires the key for the selected environment", () => {
    expect(
      createPosthogFactsSender({ CAMPAIGN_ENV: "prod", POSTHOG_STAGING_API_KEY: "staging" }),
    ).toBeNull()
    expect(
      createPosthogFactsSender({
        CAMPAIGN_ENV: "dev",
        POSTHOG_PRODUCTION_API_KEY: "production",
      }),
    ).toBeNull()
  })

  it("rejects a missing deployed tier, a typo, and reused project keys", () => {
    expect(() =>
      createPosthogFactsSender({ AWS_LAMBDA_FUNCTION_NAME: "deployed", ...keys }),
    ).toThrow(/CAMPAIGN_ENV/)
    expect(() => createPosthogFactsSender({ CAMPAIGN_ENV: "prodd", ...keys })).toThrow(
      /CAMPAIGN_ENV/,
    )
    expect(() =>
      createPosthogFactsSender({
        POSTHOG_STAGING_API_KEY: "same",
        POSTHOG_PRODUCTION_API_KEY: "same",
      }),
    ).toThrow(/must differ/)
  })

  it("keeps failed sends retryable by the cursor-based forwarder", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503 })),
    )
    const sender = createPosthogFactsSender({ ...keys, CAMPAIGN_ENV: "prod" })!
    await expect(
      sender([
        {
          event: "campaign_signup",
          uuid: "00000000-0000-8000-8000-000000000001",
          timestamp: "2026-09-07T00:00:00Z",
          properties: {},
        },
      ]),
    ).rejects.toThrow(/503/)
  })
})
