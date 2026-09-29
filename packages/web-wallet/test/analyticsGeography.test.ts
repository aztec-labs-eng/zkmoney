/**
 * The wallet's analytics requests through the deployed /svc proxy to the real ingest route, with
 * CloudFront's viewer location on every request. Only what the consent-gated channel sends may be
 * stored with a country and region. Postgres and PostHog are fakes; nothing leaves loopback.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import vm from "node:vm"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { eventsIngestServer } from "../../backend/zkmoney-api/test/support/eventsIngestServer"
import { resetDemoFlagForTests } from "../src/dev/demoFlag"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://wallet.test/svc/usage")
const analytics = await import("../src/lib/analytics")

const proxySource = readFileSync(
  join(__dirname, "../../../iac/modules/app-tier/modules/web-wallet/lambda/index.mjs"),
  "utf8",
)
const INGEST_KEY = "w".repeat(64)
const EDGE = {
  "x-origin-verify": "cloudfront-only",
  "cloudfront-viewer-country": "DE",
  "cloudfront-viewer-country-region": "BE",
  "cloudfront-viewer-city": "Berlin",
}
const realFetch = globalThis.fetch

let ingest: Awaited<ReturnType<typeof eventsIngestServer>>
let proxy: (event: Record<string, unknown>) => Promise<{ statusCode: number }>
/** The browser's POSTs, each finished through the proxy and the route. */
let deliveries: Promise<number>[] = []

beforeAll(async () => {
  ingest = await eventsIngestServer(INGEST_KEY)
  const upstream = ingest.url
  const params: Record<string, string> = {
    PROXY_ROUTES: JSON.stringify({
      usage: {
        upstream,
        paths: ["/events"],
        headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
      },
    }),
    ZKMONEY_METRICS_KEY: INGEST_KEY,
  }
  proxy = vm.runInNewContext(
    proxySource
      .replace(/import .* from "@aws-sdk\/client-ssm";/, "")
      .replace("export const handler", "const handler") + "\nhandler",
    {
      SSMClient: class {
        async send() {
          return {
            Parameters: Object.entries(params).map(([Name, Value]) => ({
              Name: `/t/${Name}`,
              Value,
            })),
          }
        }
      },
      GetParametersByPathCommand: class {},
      process: { env: { SECRETS_PATH: "/t/", ORIGIN_VERIFY: EDGE["x-origin-verify"] } },
      // jsdom's AbortSignal is not the one Node's fetch accepts; the timeout is not under test.
      fetch: (target: string, init: RequestInit) =>
        realFetch(target, { ...init, signal: undefined }),
      Buffer,
      AbortSignal,
    },
  )
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const { pathname } = new URL(url)
    const delivery = proxy({
      rawPath: pathname,
      headers: EDGE,
      requestContext: { http: { method: init.method } },
      body: init.body,
    }).then((response) => response.statusCode)
    deliveries.push(delivery)
    return delivery.then(() => new Response(null, { status: 204 }))
  })
})

afterAll(async () => {
  vi.unstubAllGlobals()
  analytics.bindAnalyticsConsent(() => false)
  await ingest.close()
})

beforeEach(() => {
  ingest.rows.length = 0
  ingest.captured.length = 0
  deliveries = []
})

const settle = async () => {
  expect(await Promise.all(deliveries)).toEqual(deliveries.map(() => 204))
}

const geography = (props: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("geo_")))

describe("wallet usage events at the ingest route", () => {
  it("send nothing before a consent answer is bound", async () => {
    analytics.fireEvent("pxe_boot_completed")
    await settle()
    expect(ingest.rows).toEqual([])
  })

  it("send nothing when consent is denied", async () => {
    analytics.bindAnalyticsConsent(() => false)
    analytics.fireEvent("send_submitted", { flow: "send" })
    await settle()
    expect(ingest.rows).toEqual([])
  })

  it("carry the country and region once consent is granted, and nothing after it is revoked", async () => {
    let consent = true
    analytics.bindAnalyticsConsent(() => consent)
    analytics.fireEvent("wallet_entered", { entry: "direct" })
    analytics.fireEvent("passkey_ceremony", {
      ceremony: "unlock",
      outcome: "succeeded",
      flow: "unlock",
    })
    await settle()
    expect(ingest.rows.map((row) => [row.event, geography(row.payload)])).toEqual([
      ["wallet_entered", { geo_country: "DE", geo_region: "DE-BE" }],
      ["passkey_ceremony", { geo_country: "DE", geo_region: "DE-BE" }],
    ])
    expect(ingest.captured.map((event) => geography(event.properties ?? {}))).toEqual([
      { geo_country: "DE", geo_region: "DE-BE" },
      { geo_country: "DE", geo_region: "DE-BE" },
    ])
    expect(JSON.stringify(ingest)).not.toContain("Berlin")

    consent = false
    ingest.rows.length = 0
    analytics.fireEvent("send_submitted", { flow: "send" })
    await settle()
    expect(ingest.rows).toEqual([])
    analytics.bindAnalyticsConsent(() => false)
  })

  it("send nothing in demo mode, even with consent", async () => {
    analytics.bindAnalyticsConsent(() => true)
    window.history.replaceState({}, "", "/?demo=activity")
    resetDemoFlagForTests()
    try {
      analytics.fireEvent("send_submitted", { flow: "send" })
      await settle()
      expect(ingest.rows).toEqual([])
    } finally {
      window.history.replaceState({}, "", "/")
      sessionStorage.removeItem("webwallet.demo")
      resetDemoFlagForTests()
      analytics.bindAnalyticsConsent(() => false)
    }
  })

  it("keep the signup stream free of geography, whatever the consent answer", async () => {
    for (const granted of [false, true]) {
      analytics.bindAnalyticsConsent(() => granted)
      analytics.fireEvent("passkey_ceremony", {
        ceremony: "create",
        outcome: "succeeded",
        flow: "onboarding",
      })
      analytics.fireSignupEvent({ event: "handoff_received", props: { receipt: "plain" } })
      analytics.fireSignupEvent({
        event: "handoff_adopted",
        props: { key_source: "ceremony", material: "none" },
      })
    }
    analytics.bindAnalyticsConsent(() => false)
    await settle()
    expect(ingest.rows).toHaveLength(6)
    for (const row of ingest.rows) {
      expect(row.platform, row.event).toBe("web-signup")
      expect(geography(row.payload), row.event).toEqual({})
    }
    expect(ingest.captured).toEqual([])
  })
})
