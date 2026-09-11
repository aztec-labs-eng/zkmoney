import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  reportButtonServer,
  type ReportEnvironment,
} from "../../../backend/zkmoney-api/test/pg/reportButtonServer"

vi.mock("../../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../../src/ui/hooks", () => ({ writeClipboard: vi.fn() }))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({ title, onClick, isDisabled }: any) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: any) => <button onClick={onClick}>{ariaLabel}</button>,
}))

let backend: Awaited<ReturnType<typeof reportButtonServer>>
let root: Root
let container: HTMLDivElement

beforeAll(async () => {
  backend = await reportButtonServer()
})
afterAll(async () => {
  try {
    if (!backend) return
    for (const environment of ["staging", "production"] as const) {
      for (const row of await backend.rows(environment)) {
        expect(row).toMatchObject({
          posthog_attempts: 0,
          posthog_payload: null,
          posthog_delivered_at: null,
        })
      }
    }
  } finally {
    await backend?.close()
    vi.unstubAllEnvs()
  }
  // Shutdown flushes each real usage forwarder, proving both capture keys remained enabled.
  expect(backend.captures.map((capture) => capture.api_key).sort()).toEqual([
    "local-production-capture-key",
    "local-staging-capture-key",
  ])
  expect(backend.captures.flatMap((capture) => capture.batch).map((event) => event.event)).toEqual([
    "onboarding_started",
    "onboarding_started",
  ])
  expect(JSON.stringify(backend.captures)).not.toMatch(/private|error_reported|report_id/)
  expect(JSON.stringify(backend.audit)).not.toMatch(/private|retained detail|csrf|cookie/)
})
beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.history.replaceState({}, "", "/")
  window.sessionStorage.removeItem("webwallet.demo")
})

async function wallet(environment: ReportEnvironment, consent: boolean) {
  vi.resetModules()
  vi.stubEnv("VITE_ZKMONEY_API_URL", backend.urls[environment])
  vi.stubEnv("VITE_APP_VERSION", "1.2.3")
  const analytics = await import("../../src/lib/analytics")
  const errors = await import("../../src/errors/errorModal")
  const Host = (await import("../../src/errors/ErrorModalHost")).ErrorModalHost
  analytics.bindAnalyticsConsent(() => consent)
  act(() => root.render(<Host />))
  return { analytics, errors }
}

async function clickReport() {
  const report = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Report",
  )!
  expect(report).toBeDefined()
  const realFetch = globalThis.fetch
  let request: Promise<Response> | undefined
  const observe = vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
    request = realFetch(...args)
    return request
  })
  let requests = 0
  try {
    await act(async () => {
      report.click()
      await request
    })
    requests = observe.mock.calls.length
  } finally {
    observe.mockRestore()
  }
  expect(container.textContent).toContain("Sent")
  return requests
}

describe("Report button through ingestion, Postgres and authenticated console reads", () => {
  it.each([
    ["staging", false],
    ["staging", true],
    ["production", false],
    ["production", true],
  ] as const)("reads the %s submission with analytics consent %s", async (environment, consent) => {
    const { analytics, errors } = await wallet(environment, consent)
    expect(analytics.analyticsEnabled()).toBe(consent)
    const before = await backend.rows(environment)
    act(() =>
      errors.showReportableError(
        new TypeError("Failed to fetch alice@private.example"),
        "deposit:send",
      ),
    )
    await clickReport()
    const rows = await backend.rows(environment)
    expect(rows).toHaveLength(before.length + 1)
    const stored = rows.at(-1)!
    expect(stored.session_id).toBe(analytics.reportId())
    expect(stored.session_id).not.toBe(analytics.sessionId())
    expect(stored).toMatchObject({
      title: "Unexpected error",
      message: "Failed to fetch alice@private.example",
      context: "deposit:send",
      platform: "web",
      app_version: "1.2.3",
      report_environment: environment,
    })
    expect(stored.detail).toContain("TypeError: Failed to fetch alice@private.example")
    expect((await backend.read(environment, `records/${stored.id}`, {}, false)).status).toBe(401)
    const detailResponse = await backend.read(environment, `records/${stored.id}`)
    expect(detailResponse.status).toBe(200)
    expect(detailResponse.headers.get("cache-control")).toBe("no-store")
    expect(await detailResponse.json()).toMatchObject({
      environment,
      sourceId: "error-reports",
      id: stored.id,
      detail: stored.detail,
      message: stored.message,
      appVersion: "1.2.3",
      metadata: { sessionId: analytics.reportId(), reportEnvironment: environment },
    })
    const filtered = await backend.read(environment, "search", {
      method: "POST",
      body: JSON.stringify({ reportId: stored.id, search: "private.example" }),
    })
    expect(filtered.status).toBe(200)
    const page = await filtered.json()
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ environment, id: stored.id })
    const summary = await backend.read(environment, "summary", {
      method: "POST",
      body: JSON.stringify({ reportId: stored.id, search: "private.example", asOf: page.asOf }),
    })
    expect(summary.status).toBe(200)
    expect(await summary.json()).toMatchObject({ environment, submissions: "1", asOf: page.asOf })
  })

  it("reads retained same-ID reports from separate databases with the same login session", async () => {
    expect(backend.session.subject).toBe("google-subject-123")
    for (const environment of ["staging", "production"] as const) {
      const response = await backend.read(environment, "records/1")
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        environment,
        id: "1",
        title: `${environment} retained report`,
        detail: "retained detail",
      })
    }
    const refused = await backend.read("staging", "search", {
      method: "POST",
      headers: { "x-csrf-token": "incorrect" },
      body: "{}",
    })
    expect(refused.status).toBe(403)
  })

  it("suppresses demo Report submissions before they reach ingestion", async () => {
    window.history.replaceState({}, "", "/?demo=activity")
    const { errors } = await wallet("staging", true)
    const before = await backend.rows("staging")
    act(() => errors.showReportableError(new Error("demo fixture"), "deposit:send"))
    expect(await clickReport()).toBe(0)
    expect(await backend.rows("staging")).toEqual(before)
  })
})
