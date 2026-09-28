import { JSDOM } from "jsdom"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  contractColumns,
  reportButtonServer,
  reportEnvironments,
  type ReportEnvironment,
} from "../../../backend/zkmoney-api/test/pg/reportButtonServer"

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
const iphoneEnv = {
  device_class: "phone",
  os: "ios",
  os_major: 18,
  browser: "safari",
  browser_major: 26,
  provider: "unknown",
}

let backend: Awaited<ReturnType<typeof reportButtonServer>>
let sendCampaignErrorReport: typeof import("../../src/lib/errorReport").sendCampaignErrorReport
let ping: typeof import("../../src/lib/metrics").ping
const dom = new JSDOM("", { url: "https://launch.staging.zk.money" })
const accepted: [ReportEnvironment, string][] = []

beforeAll(async () => {
  // The campaign keeps its report id in localStorage and reads the device from navigator. Only
  // those globals are replaced: ingest needs Node's fetch.
  Object.defineProperty(dom.window.navigator, "userAgent", { value: IPHONE, configurable: true })
  vi.stubGlobal("localStorage", dom.window.localStorage)
  vi.stubGlobal("navigator", dom.window.navigator)
  // The passkey tracker samples the device when its module loads, so import after the stubs.
  sendCampaignErrorReport = (await import("../../src/lib/errorReport")).sendCampaignErrorReport
  ping = (await import("../../src/lib/metrics")).ping
  backend = await reportButtonServer()
})
afterAll(async () => {
  try {
    if (!backend) return
    try {
      await backend.drain()
      for (const environment of reportEnvironments) {
        for (const row of await backend.rows(environment)) {
          // The export worker delivers every accepted report.
          expect(row.posthog_delivered_at).not.toBeNull()
        }
      }
    } finally {
      await backend.close()
    }
    expect(backend.exported().every((event) => event.environment)).toBe(true)
    expect(
      backend
        .reportExports()
        .map((event) => [event.environment, event.properties.report_id])
        .sort(),
    ).toEqual([...accepted].sort())
    for (const environment of reportEnvironments) {
      const analytics = backend
        .analyticsExports()
        .filter((event) => event.environment === environment)
      expect(analytics.map((event) => event.event).sort()).toEqual([
        "campaign_landing_view",
        "onboarding_started",
        "paylink_funnel",
      ])
      expect(
        analytics.find((event) => event.event === "campaign_landing_view")!.properties,
      ).toMatchObject({ platform: "campaign-web", metrics_environment: environment })
    }
    const reportId = dom.window.localStorage.getItem("lcw.rid")!
    expect(JSON.stringify(backend.analyticsExports())).not.toMatch(/private|report_id/)
    expect(JSON.stringify(backend.exported())).not.toContain(reportId)
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})

/** Runs fire-and-forget campaign sends and returns the ingest responses they produced. */
async function deliver(send: () => void) {
  const realFetch = globalThis.fetch
  const responses: Promise<Response>[] = []
  const observe = vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
    const response = realFetch(...args)
    responses.push(response)
    return response
  })
  try {
    send()
    return await Promise.all(responses)
  } finally {
    observe.mockRestore()
  }
}

describe("campaign reports through real ingest, Postgres and the export worker", () => {
  it.each(reportEnvironments)("stores the %s campaign report", async (environment) => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", backend.urls[environment])
    const before = await backend.rows(environment)
    const failure = new Error("Reserve proxy refused alice@private.example")
    const responses = await deliver(() => {
      ping("campaign_landing_view", { source: "direct", page: "landing" })
      sendCampaignErrorReport({
        context: "campaign:reserve",
        title: "Reserve failed",
        error: failure,
      })
    })
    expect(responses.map((response) => response.status)).toEqual([204, 204])
    const rows = await backend.rows(environment)
    expect(rows).toHaveLength(before.length + 1)
    const stored = rows.at(-1)!
    accepted.push([environment, stored.posthog_uuid])
    expect(stored).toMatchObject({
      title: "Reserve failed",
      message: failure.message,
      detail: failure.stack,
      context: "campaign:reserve",
      session_id: dom.window.localStorage.getItem("lcw.rid"),
      platform: "campaign-web",
      app_version: "1",
      report_environment: environment,
    })
    expect(stored.env).toEqual(iphoneEnv)
    const visible = (await backend.visible(environment)).find((row) => row.id === stored.id)
    expect(Object.keys(visible ?? {}).sort()).toEqual([...contractColumns].sort())
    expect(visible).toMatchObject({
      title: stored.title,
      message: stored.message,
      detail: stored.detail,
      context: stored.context,
      session_id: stored.session_id,
      platform: "campaign-web",
      app_version: "1",
      created_at: stored.created_at,
      report_environment: environment,
    })

    const exported = await backend.waitForReportExport(environment, stored.posthog_uuid)
    expect(exported.properties).toMatchObject({
      metrics_environment: environment,
      platform: "campaign-web",
      app_version: "1",
      context: "campaign:reserve",
      title: "Reserve failed",
      export_version: 2,
      device_class: iphoneEnv.device_class,
      os: iphoneEnv.os,
      browser: iphoneEnv.browser,
      provider: iphoneEnv.provider,
    })
    expect(exported.properties).not.toHaveProperty("os_major")
    expect(exported.properties).not.toHaveProperty("browser_major")
    for (const secret of ["alice", "private.example", stored.session_id]) {
      expect(JSON.stringify(exported)).not.toContain(secret)
    }
  })

  it("rejects an invalid campaign report without storing it", async () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", backend.urls.staging)
    const before = await backend.rows("staging")
    const responses = await deliver(() =>
      sendCampaignErrorReport({ context: "campaign:push", title: "", error: "no key" }),
    )
    expect(responses.map((response) => response.status)).toEqual([400])
    expect(await backend.rows("staging")).toEqual(before)
  })
})
