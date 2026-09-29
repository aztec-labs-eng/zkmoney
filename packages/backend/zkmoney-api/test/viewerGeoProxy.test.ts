/**
 * The deployed /svc proxy in front of the real ingest gate and routes, on loopback. CloudFront is
 * represented by the Function URL events it produces; this shows what the proxy and the API do with
 * those headers, not what CloudFront itself does with a viewer's request. Postgres and PostHog are
 * fakes, so nothing leaves the process.
 */
import { readFileSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import vm from "node:vm"
import express from "express"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { requireMetricsKey } from "../src/metricsKey.js"
import type { Pool } from "../src/db/pool.js"
import { PosthogForwarder } from "../src/posthog/forwarder.js"
import { createErrorReportsRouter } from "../src/routes/errorReports.js"
import { createEventsRouter, VIEWER_GEO_HEADER } from "../src/routes/events.js"
import { createPaylinkEventsRouter } from "../src/routes/paylinkEvents.js"

const IAC = new URL("../../../../iac/modules/app-tier/", import.meta.url)
const proxySource = readFileSync(new URL("modules/web-wallet/lambda/index.mjs", IAC), "utf8")
const INGEST_KEY = "i".repeat(64)
const ORIGIN_VERIFY = "cloudfront-only"
const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
const wallet = { session_id: sid, platform: "web", app_version: "dev" }

/** Every viewer location header the wallet distribution's origin request policy adds. */
const CLOUDFRONT_LOCATION = {
  "cloudfront-viewer-country": "US",
  "cloudfront-viewer-country-region": "CA",
  "cloudfront-viewer-country-name": "United%20States",
  "cloudfront-viewer-country-region-name": "California",
  "cloudfront-viewer-city": "San%20Jose",
  "cloudfront-viewer-postal-code": "95113",
  "cloudfront-viewer-latitude": "37.33",
  "cloudfront-viewer-longitude": "-121.89",
  "cloudfront-viewer-metro-code": "807",
  "cloudfront-viewer-time-zone": "America/Los_Angeles",
  "cloudfront-viewer-asn": "64496",
  "cloudfront-viewer-address": "198.51.100.10:46532",
}
const FINER = ["San", "95113", "37.33", "121.89", "807", "Los_Angeles", "64496", "198.51.100.10"]

const inserts: { sql: string; params: unknown[] }[] = []
const pool = {
  query: vi.fn(async (sql: string, params: unknown[]) => {
    inserts.push({ sql, params })
    return { rows: [] }
  }),
} as unknown as Pool
const posthogFetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
const forwarder = new PosthogForwarder(
  {
    environment: "production",
    apiKey: "phc_test",
    host: "https://ph.invalid",
    flushIntervalMs: 60_000,
    maxBatch: 100,
    maxQueue: 100,
  },
  posthogFetch,
)
const gate = requireMetricsKey(INGEST_KEY)
const api = express()
api.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
api.use(
  "/v1/usage/events",
  gate,
  createEventsRouter(pool, forwarder, () => new Date()),
)
api.use("/v1/usage/error-reports", gate, createErrorReportsRouter(pool, "production"))
api.use(
  "/v1/usage/paylink-events",
  gate,
  createPaylinkEventsRouter(pool, "loopback-pepper-0123456789abcdef"),
)
let server: Server
let upstream: string
let proxy: (event: Record<string, unknown>) => Promise<{ statusCode: number }>

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = api.listen(0, "127.0.0.1", () => resolve())
  })
  upstream = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/usage`
  const params: Record<string, string> = {
    PROXY_ROUTES: JSON.stringify({
      usage: {
        upstream,
        paths: ["/events", "/paylink-events", "/error-reports", "/feedback"],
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
      process: { env: { SECRETS_PATH: "/t/", ORIGIN_VERIFY } },
      fetch: (target: string, init: RequestInit) => {
        // Loopback only: the route table above is the only upstream.
        expect(target.startsWith(upstream)).toBe(true)
        return fetch(target, init)
      },
      Buffer,
      AbortSignal,
    },
  )
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(async () => {
  await forwarder.flush()
  inserts.length = 0
  posthogFetch.mockClear()
})

/** A request as CloudFront hands it to the Function URL. */
const viaEdge = (
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = CLOUDFRONT_LOCATION,
) =>
  proxy({
    rawPath: `/svc/usage${path}`,
    headers: { "x-origin-verify": ORIGIN_VERIFY, "x-forwarded-for": "192.0.2.1", ...headers },
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify(body),
  })

const payload = () => JSON.parse(inserts[0].params[5] as string) as Record<string, unknown>

const exported = async () => {
  await forwarder.flush()
  return posthogFetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body as string).batch) as {
    event: string
    properties: Record<string, unknown>
  }[]
}

const geography = (props: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("geo_")))

describe("wallet edge to ingest", () => {
  it("stores and exports only the country and region on a consented wallet event", async () => {
    const res = await viaEdge("/events", {
      event: "deposit_swept",
      ...wallet,
      props: { viewport: "md", geo_country: "FR", geo_region: "FR-IDF" },
    })
    expect(res.statusCode).toBe(204)
    expect(payload()).toEqual({ viewport: "md", geo_country: "US", geo_region: "US-CA" })
    const [sent] = await exported()
    expect(geography(sent.properties)).toEqual({ geo_country: "US", geo_region: "US-CA" })
    expect(sent.properties.$geoip_disable).toBe(true)
    const everything = JSON.stringify({ inserts, sent })
    for (const finer of FINER) expect(everything).not.toContain(finer)
  })

  it("carries the geography of the consented wallet passkey result", async () => {
    await viaEdge("/events", {
      event: "passkey_ceremony",
      ...wallet,
      props: { ceremony: "unlock", outcome: "succeeded", flow: "unlock", viewport: "sm" },
    })
    expect(geography(payload())).toEqual({ geo_country: "US", geo_region: "US-CA" })
    const [sent] = await exported()
    expect(geography(sent.properties)).toEqual({ geo_country: "US", geo_region: "US-CA" })
  })

  it("sends a country alone when CloudFront gives no region", async () => {
    const { "cloudfront-viewer-country-region": _region, ...countryOnly } = CLOUDFRONT_LOCATION
    await viaEdge("/events", { event: "wallet_entered", ...wallet }, countryOnly)
    expect(geography(payload())).toEqual({ geo_country: "US" })
  })

  it.each([
    ["no CloudFront location", { "x-viewer-geo": "FR-IDF" }],
    ["a repeated country header", { "cloudfront-viewer-country": "FR,US", "x-viewer-geo": "FR" }],
    ["a malformed country", { "cloudfront-viewer-country": "usa" }],
  ])("stores no geography with %s, whatever the viewer sent", async (_, headers) => {
    await viaEdge("/events", { event: "wallet_entered", ...wallet }, headers)
    expect(geography(payload())).toEqual({})
    const [sent] = await exported()
    expect(geography(sent.properties)).toEqual({})
  })

  it.each([
    [
      "a campaign ping",
      {
        event: "campaign_wallet_handoff",
        platform: "campaign-web",
        app_version: "1",
        props: { trigger: "click" },
      },
    ],
    ["a campaign ping claiming the wallet envelope", { event: "campaign_landing_view", ...wallet }],
    [
      "the paylink landing beacon",
      { event: "paylink_landing_view", platform: "paylink-web", props: { path: "/claim" } },
    ],
    [
      "a hand-off diagnostic",
      { event: "handoff_received", platform: "web-signup", props: { receipt: "plain" } },
    ],
    [
      "a signup passkey result",
      {
        event: "passkey_ceremony",
        platform: "web-signup",
        app_version: "dev",
        props: { outcome: "succeeded" },
      },
    ],
    [
      "a campaign passkey result",
      {
        event: "passkey_ceremony",
        platform: "campaign-web",
        app_version: "1",
        props: { outcome: "succeeded" },
      },
    ],
  ])("keeps %s free of geography", async (_, body) => {
    const props = (body as { props?: Record<string, unknown> }).props
    const res = await viaEdge("/events", { ...body, props: { ...props, geo_country: "FR" } })
    expect(res.statusCode).toBe(204)
    expect(geography(payload())).toEqual({})
    for (const sent of await exported()) expect(geography(sent.properties)).toEqual({})
  })

  it("keeps paylink lifecycle events and error reports free of geography", async () => {
    const paylink = await viaEdge("/paylink-events", {
      stage: "claimed",
      flavor: "direct",
      amount_bucket: "<10",
      paylink_ph: "d".repeat(64),
      app_version: "dev",
    })
    const report = await viaEdge("/error-reports", {
      title: "t",
      message: "m",
      platform: "web",
      session_id: sid,
      app_version: "dev",
    })
    expect([paylink.statusCode, report.statusCode]).toEqual([204, 204])
    expect(inserts).toHaveLength(2)
    expect(JSON.stringify(inserts)).not.toMatch(/geo_|US-CA|"US"|California/)
  })

  it("refuses a caller without CloudFront's origin credential or the ingest key", async () => {
    const direct = await proxy({
      rawPath: "/svc/usage/events",
      headers: CLOUDFRONT_LOCATION,
      requestContext: { http: { method: "POST" } },
      body: JSON.stringify({ event: "wallet_entered", ...wallet }),
    })
    expect(direct.statusCode).toBe(403)
    const bypass = await fetch(`${upstream}/events`, {
      method: "POST",
      headers: { "content-type": "application/json", [VIEWER_GEO_HEADER]: "FR-IDF" },
      body: JSON.stringify({ event: "wallet_entered", ...wallet }),
    })
    expect(bypass.status).toBe(401)
    expect(inserts).toEqual([])
  })

  it("names the header the API edge forwards", () => {
    const edge = readFileSync(new URL("zkmoney-api.tf", IAC), "utf8")
    const forwarded = edge.match(/forward_headers\s*=\s*\[([^\]]*)\]/)![1]
    expect(forwarded.split(",").map((h) => h.trim().replace(/"/g, ""))).toContain(VIEWER_GEO_HEADER)
    expect(proxySource).toContain(`"${VIEWER_GEO_HEADER}"`)
  })
})
