import { JSDOM } from "jsdom"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  contractColumns,
  reportButtonServer,
  reportEnvironments,
  type ReportEnvironment,
} from "../../../backend/zkmoney-api/test/pg/reportButtonServer"
import { sendCampaignErrorReport } from "../../src/lib/errorReport"
import { ping } from "../../src/lib/metrics"

let backend: Awaited<ReturnType<typeof reportButtonServer>>
const dom = new JSDOM("", { url: "https://launch.staging.zk.money" })
const accepted: [ReportEnvironment, string][] = []

beforeAll(async () => {
  // The campaign keeps its report id in localStorage. Only that global is replaced: ingest needs
  // Node's fetch.
  vi.stubGlobal("localStorage", dom.window.localStorage)
  backend = await reportButtonServer()
})
afterAll(async () => {
  try {
    if (!backend) return
    try {
      await backend.drain()
      for (const environment of reportEnvironments) {
        for (const row of await backend.rows(environment)) {
          // Report forwarding is still enabled: the worker delivers every accepted report.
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
    })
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
