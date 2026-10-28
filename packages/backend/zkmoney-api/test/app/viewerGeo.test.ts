import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import express from "express"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import type { Pool } from "../../src/db/pool.js"
import { PosthogForwarder, resolvePosthogConfig } from "../../src/posthog/forwarder.js"
import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import {
  FORWARDED_EVENTS,
  FORWARDED_PROPS,
  ONBOARDING_EVENT_PROPS,
  VIEWER_GEO_HEADER,
  VIEWER_GEO_PROPS,
  WALLET_USAGE_EVENTS,
  createEventsRouter,
  isConsentedWalletEvent,
  projectPasskeyProps,
  viewerGeo,
} from "../../src/routes/events.js"
import { paylinkEventsServer } from "../support/paylinkEventsServer.js"

const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
const sha = "0123456789abcdef0123456789abcdef01234567"
const clock = "2026-09-29T10:42:17.123Z"
const wallet = { session_id: sid, platform: "web", app_version: "dev" }
const US_CA = { geo_country: "US", geo_region: "US-CA" }

const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] }))
const pool = { query } as unknown as Pool
const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
const forwarder = new PosthogForwarder(
  {
    environment: "staging",
    apiKey: "phc_test",
    host: "https://ph.invalid",
    flushIntervalMs: 60_000,
    maxBatch: 100,
    maxQueue: 100,
  },
  fetchFn,
)
const app = express()
app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
app.use(
  "/events",
  createEventsRouter(pool, forwarder, () => new Date(clock)),
)
let server: Server
let url: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve())
  })
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(async () => {
  await forwarder.flush()
  query.mockClear()
  fetchFn.mockClear()
})

const post = (body: Record<string, unknown>, geo?: string, contentType = "application/json") =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": contentType,
      ...(geo === undefined ? {} : { [VIEWER_GEO_HEADER]: geo }),
    },
    body: JSON.stringify(body),
  })

/** The stored payload of the one row this test inserted. */
const stored = () => {
  expect(query).toHaveBeenCalledOnce()
  return JSON.parse(query.mock.calls[0][1][5] as string) as Record<string, unknown>
}

/** Every event PostHog received, with the forwarder's envelope. */
const exported = async () => {
  await forwarder.flush()
  return fetchFn.mock.calls.flatMap(([, init]) => JSON.parse(init.body as string).batch) as {
    event: string
    distinct_id: string
    properties: Record<string, unknown>
  }[]
}

const geoOf = (props: Record<string, unknown>) =>
  Object.fromEntries(VIEWER_GEO_PROPS.filter((k) => k in props).map((k) => [k, props[k]]))

describe("viewerGeo", () => {
  it("reads a country, qualifying the region with it", () => {
    expect(viewerGeo("US-CA")).toEqual(US_CA)
    expect(viewerGeo("GB")).toEqual({ geo_country: "GB" })
    expect(viewerGeo("JP-13")).toEqual({ geo_country: "JP", geo_region: "JP-13" })
  })

  it.each([
    undefined,
    "",
    "us",
    "USA",
    "US-",
    "US-CALI",
    "US-ca",
    "US, GB",
    "US-CA,GB",
    "-CA",
    " US",
  ])("keeps nothing from %j", (header) => expect(viewerGeo(header)).toEqual({}))
})

describe("eligible events", () => {
  it("are exactly the wallet's consent-gated events, all exported", () => {
    for (const event of WALLET_USAGE_EVENTS) expect(FORWARDED_EVENTS.has(event), event).toBe(true)
    for (const event of [
      "paylink_landing_view",
      "campaign_landing_view",
      "campaign_wallet_handoff",
      "campaign_reserved",
      ...ONBOARDING_EVENT_PROPS.keys(),
    ]) {
      expect(WALLET_USAGE_EVENTS.has(event), event).toBe(false)
    }
  })

  it("never take a geography key from the client's props", () => {
    for (const key of VIEWER_GEO_PROPS) expect(FORWARDED_PROPS[key], key).toBeUndefined()
  })

  it("need the wallet channel's envelope", () => {
    const row = { event: "send_submitted", ...wallet }
    expect(isConsentedWalletEvent(row)).toBe(true)
    expect(isConsentedWalletEvent({ ...row, app_version: sha })).toBe(true)
    for (const change of [
      { event: "campaign_landing_view" },
      { platform: "web-signup" },
      { platform: null },
      { session_id: null },
      { session_id: "0x" + "ab".repeat(20) },
      { app_version: null },
      { app_version: "1" },
    ]) {
      expect(isConsentedWalletEvent({ ...row, ...change }), JSON.stringify(change)).toBe(false)
    }
  })
})

describe("POST /events with the proxy's geography header", () => {
  it("stores and exports the same country and region on a consented wallet event", async () => {
    const res = await post(
      { event: "send_submitted", ...wallet, props: { viewport: "sm", amount_bucket: "<50" } },
      "US-CA",
    )
    expect(res.status).toBe(204)
    expect(stored()).toEqual({ viewport: "sm", amount_bucket: "<50", ...US_CA })
    const [sent] = await exported()
    expect(sent.properties).toEqual({
      viewport: "sm",
      amount_bucket: "<50",
      platform: "web",
      app_version: "dev",
      ...US_CA,
      metrics_environment: "staging",
      $process_person_profile: false,
      $process_person_profiles: false,
      $geoip_disable: true,
    })
  })

  it("gives the backup passkey events geography, and keeps their id out of the export", async () => {
    for (const event of ["backup_passkey_add", "backup_passkey_sign_in"]) {
      query.mockClear()
      const props = {
        outcome: "succeeded",
        provider: "other",
        aaguid: "11111111-2222-3333-4444-555555555555",
      }
      await post({ event, ...wallet, props }, "US-CA")
      expect(stored()).toEqual({ ...props, ...US_CA })
    }
    for (const sent of await exported()) {
      expect(sent.properties).toMatchObject({ outcome: "succeeded", provider: "other", ...US_CA })
      expect(sent.properties).not.toHaveProperty("aaguid")
    }
  })

  it("stores a country alone, and nothing without a valid header", async () => {
    await post({ event: "pxe_boot_completed", ...wallet }, "GB")
    expect(geoOf(stored())).toEqual({ geo_country: "GB" })
    for (const header of [undefined, "gb", "GB-XXXX", "US,GB"]) {
      query.mockClear()
      await post({ event: "pxe_boot_completed", ...wallet }, header)
      expect(geoOf(stored()), String(header)).toEqual({})
    }
    for (const sent of await exported()) {
      if (sent.properties.geo_country === "GB") continue
      expect(geoOf(sent.properties)).toEqual({})
    }
  })

  it("replaces geography a client put in its props, and drops it without a header", async () => {
    const forged = { geo_country: "FR", geo_region: "FR-IDF", viewport: "lg" }
    await post({ event: "deposit_swept", ...wallet, props: forged }, "US-CA")
    expect(stored()).toEqual({ viewport: "lg", ...US_CA })
    query.mockClear()
    await post({ event: "deposit_swept", ...wallet, props: forged })
    expect(stored()).toEqual({ viewport: "lg" })
    const sent = await exported()
    expect(sent.map((e) => geoOf(e.properties))).toEqual([US_CA, {}])
  })

  it.each([
    ["the signup platform", { platform: "web-signup" }],
    ["the campaign platform", { platform: "campaign-web" }],
    ["the paylink page", { platform: "paylink-web" }],
    ["a native platform", { platform: "ios" }],
    ["no platform", { platform: undefined }],
    ["no session id", { session_id: undefined }],
    ["an address as the session id", { session_id: "0x" + "ab".repeat(20) }],
    ["the campaign build version", { app_version: "1" }],
    ["no build version", { app_version: undefined }],
    ["a malformed build version", { app_version: "x".repeat(64) }],
  ])("keeps no geography on a wallet event with %s, and no client geography", async (_, change) => {
    const res = await post(
      { event: "send_submitted", ...wallet, ...change, props: { geo_country: "FR" } },
      "US-CA",
    )
    expect(res.status).toBe(204)
    expect(geoOf(stored())).toEqual({})
    for (const sent of await exported()) expect(geoOf(sent.properties)).toEqual({})
  })

  it.each([
    "campaign_landing_view",
    "campaign_wallet_handoff",
    "campaign_reserve_failed",
    "campaign_reminder_clicked",
    "paylink_landing_view",
    "rate_probe",
  ])("keeps no geography on %s, even with the wallet envelope", async (event) => {
    await post({ event, ...wallet, props: { geo_country: "FR", geo_region: "FR-IDF" } }, "US-CA")
    expect(geoOf(stored())).toEqual({})
    for (const sent of await exported()) expect(geoOf(sent.properties)).toEqual({})
  })

  it("forwards a campaign reminder click with its source and no geography", async () => {
    await post(
      {
        event: "campaign_reminder_clicked",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "email" },
      },
      "US-CA",
    )
    expect(stored()).toEqual({ source: "email" })
    const [sent] = await exported()
    expect(sent.event).toBe("campaign_reminder_clicked")
    expect(sent.distinct_id).toBe("anonymous")
    expect(sent.properties).toEqual({
      source: "email",
      platform: "campaign-web",
      app_version: "1",
      metrics_environment: "staging",
      $process_person_profile: false,
      $process_person_profiles: false,
      $geoip_disable: true,
    })
  })

  it("keeps no geography on the text/plain landing beacon", async () => {
    await post(
      { event: "paylink_landing_view", platform: "paylink-web", props: { path: "/claim" } },
      "US-CA",
      "text/plain",
    )
    expect(stored()).toEqual({ path: "/claim" })
  })

  it.each([...ONBOARDING_EVENT_PROPS.keys()])(
    "stores %s at the hour with no geography, whatever the envelope",
    async (event) => {
      await post({ event, ...wallet, props: { geo_country: "FR" } }, "US-CA")
      const [sql, params] = query.mock.calls[0]
      expect(sql).toContain("date_trunc('hour'")
      expect(params.slice(0, 5)).toEqual([event, null, null, null, null])
      expect(stored()).toEqual({})
      expect(await exported()).toEqual([])
    },
  )

  describe("passkey_ceremony", () => {
    const props = { ceremony: "sign_in", outcome: "succeeded", flow: "enter", viewport: "sm" }

    it("stores and exports geography on the consented wallet result", async () => {
      await post({ event: "passkey_ceremony", ...wallet, app_version: sha, props }, "US-CA")
      const { viewport: _viewport, ...vocabulary } = props
      expect(stored()).toEqual({ ...vocabulary, ...US_CA })
      const [sent] = await exported()
      expect(sent.properties).toMatchObject({ ...vocabulary, ...US_CA, $geoip_disable: true })
    })

    it.each([
      ["signup", { platform: "web-signup" }],
      ["campaign", { platform: "campaign-web", app_version: "1" }],
    ])("keeps the %s result identifier-free, hourly and without geography", async (_, change) => {
      await post(
        { event: "passkey_ceremony", ...wallet, ...change, props: { ...props, geo_country: "FR" } },
        "US-CA",
      )
      const [sql, params] = query.mock.calls[0]
      expect(sql).toContain("date_trunc('hour'")
      expect(params[1]).toBeNull()
      expect(geoOf(stored())).toEqual({})
      expect(await exported()).toEqual([])
    })

    it("keeps no geography on a wallet result with no analytics id", async () => {
      await post({ event: "passkey_ceremony", ...wallet, session_id: "not-a-uuid", props }, "US-CA")
      expect(geoOf(stored())).toEqual({})
      const [sent] = await exported()
      expect(sent.distinct_id).toBe("anonymous")
      expect(geoOf(sent.properties)).toEqual({})
    })

    it("leaves geography out of the hourly projection", () => {
      expect(projectPasskeyProps({ outcome: "failed", ...US_CA }, "web-signup")).toEqual({
        outcome: "failed",
      })
    })
  })
})

describe("routes without geography", () => {
  it("ignores the header on paylink lifecycle events", async () => {
    const paylink = await paylinkEventsServer()
    try {
      const res = await fetch(`${paylink.url}/paylink-events`, {
        method: "POST",
        headers: { "content-type": "application/json", [VIEWER_GEO_HEADER]: "US-CA" },
        body: JSON.stringify({
          stage: "created",
          flavor: "direct",
          amount_bucket: "<50",
          paylink_ph: "c".repeat(64),
          app_version: "dev",
        }),
      })
      expect(res.status).toBe(204)
      expect(JSON.stringify(paylink.inserts)).not.toMatch(/US-CA|geo_/)
    } finally {
      await paylink.close()
    }
  })

  it("ignores the header on error reports", async () => {
    const reports = express()
    reports.use(express.json())
    reports.use("/error-reports", createErrorReportsRouter(pool))
    const reportServer = await new Promise<Server>((resolve) => {
      const s = reports.listen(0, "127.0.0.1", () => resolve(s))
    })
    try {
      const res = await fetch(
        `http://127.0.0.1:${(reportServer.address() as AddressInfo).port}/error-reports`,
        {
          method: "POST",
          headers: { "content-type": "application/json", [VIEWER_GEO_HEADER]: "US-CA" },
          body: JSON.stringify({ title: "t", message: "m", platform: "web", app_version: "dev" }),
        },
      )
      expect(res.status).toBe(204)
      expect(JSON.stringify(query.mock.calls)).not.toMatch(/US-CA|geo_/)
    } finally {
      await new Promise<void>((resolve) => reportServer.close(() => resolve()))
    }
  })
})

describe("environment routing", () => {
  it.each([
    ["staging", "staging"],
    ["prod", "production"],
  ] as const)("sends %s geography to the %s project only, GeoIP still off", async (tier, env) => {
    const config = resolvePosthogConfig({
      OBSIDION_TIER: tier,
      POSTHOG_STAGING_API_KEY: "phc_staging",
      POSTHOG_PRODUCTION_API_KEY: "phc_production",
      POSTHOG_STAGING_HOST: "https://staging.ph.invalid",
      POSTHOG_PRODUCTION_HOST: "https://production.ph.invalid",
    })!
    const send = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }))
    const routed = new PosthogForwarder(config, send)
    routed.capture({ event: "send_submitted", distinctId: sid, properties: { ...US_CA } })
    await routed.flush()
    const [target, init] = send.mock.calls[0]
    expect(target).toBe(`https://${env}.ph.invalid/batch/`)
    const body = JSON.parse(init.body as string)
    expect(body.api_key).toBe(`phc_${env}`)
    expect(body.batch[0].properties).toMatchObject({
      ...US_CA,
      metrics_environment: env,
      $geoip_disable: true,
      $process_person_profile: false,
      $process_person_profiles: false,
    })
  })
})
