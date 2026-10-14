import { JSDOM } from "jsdom"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  contractColumns,
  reportButtonServer,
  reportEnvironments,
  type ReportEnvironment,
} from "../../../backend/zkmoney-api/test/pg/reportButtonServer"
import { FakePasskeyCeremony } from "../../../passkey-web/test/support/fakePasskeyCeremony"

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
/** Accepted report row IDs per environment. */
const accepted: { environment: ReportEnvironment; id: string }[] = []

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
        const rows = await backend.rows(environment)
        expect(rows.map((row) => row.id)).toEqual(
          accepted
            .filter((report) => report.environment === environment)
            .map((report) => report.id),
        )
        for (const row of rows) {
          // Nothing claims a report for export, so its delivery state keeps the column defaults.
          expect(row).toMatchObject({
            posthog_attempts: 0,
            posthog_payload: null,
            posthog_delivered_at: null,
          })
        }
      }
    } finally {
      await backend.close()
    }
    expect(backend.exported().every((event) => event.environment)).toBe(true)
    expect(backend.reportExports()).toEqual([])
    for (const environment of reportEnvironments) {
      const analytics = backend
        .analyticsExports()
        .filter((event) => event.environment === environment)
      // onboarding_started is kept for the hourly job, not sent live, so it is not among these.
      expect(analytics.map((event) => event.event).sort()).toEqual([
        "campaign_landing_view",
        "paylink_funnel",
        "send_submitted",
      ])
      expect(
        analytics.find((event) => event.event === "campaign_landing_view")!.properties,
      ).toMatchObject({ platform: "campaign-web", metrics_environment: environment })
    }
    const reportId = dom.window.localStorage.getItem("lcw.rid")!
    expect(JSON.stringify(backend.exported())).not.toMatch(/private|report_id/)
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

describe("campaign reports through real ingest and Postgres", () => {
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
    accepted.push({ environment, id: stored.id })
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

  it("stores the AAGUID of an other provider this page created", async () => {
    vi.stubEnv("VITE_ZKMONEY_API_URL", backend.urls.staging)
    const aaguid = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"
    // A fresh page load, so the creation below never reaches the other cases' tracker.
    vi.resetModules()
    const { passkeyTelemetry } = await import("../../src/lib/passkeyTelemetry")
    const { sendCampaignErrorReport } = await import("../../src/lib/errorReport")
    const fake = new FakePasskeyCeremony({ aaguid, onRequest: passkeyTelemetry.requestHook })
    await passkeyTelemetry.wrap(fake).create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    const before = await backend.rows("staging")
    const responses = await deliver(() =>
      sendCampaignErrorReport({
        context: "campaign:reserve",
        title: "Passkey refused: UnsupportedProviderError",
        error: "UnsupportedProviderError",
      }),
    )
    expect(responses.map((response) => response.status)).toEqual([204])
    const rows = await backend.rows("staging")
    expect(rows).toHaveLength(before.length + 1)
    const stored = rows.at(-1)!
    accepted.push({ environment: "staging", id: stored.id })
    expect(stored.env).toEqual({ ...iphoneEnv, provider: "other", aaguid })
  })
})
