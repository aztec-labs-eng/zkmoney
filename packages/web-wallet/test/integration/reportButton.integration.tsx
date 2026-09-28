import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  contractColumns,
  reportButtonServer,
  reportEnvironments,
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
let root: Root
let container: HTMLDivElement
const accepted: [ReportEnvironment, string][] = []

beforeAll(async () => {
  Object.defineProperty(navigator, "userAgent", { value: IPHONE, configurable: true })
  backend = await reportButtonServer()
})
afterAll(async () => {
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
    vi.unstubAllEnvs()
  }
  expect(backend.exported().every((event) => event.environment)).toBe(true)
  expect(
    backend
      .reportExports()
      .map((event) => [event.environment, event.properties.report_id])
      .sort(),
  ).toEqual([...accepted].sort())
  for (const environment of reportEnvironments) {
    expect(
      backend
        .analyticsExports()
        .filter((event) => event.environment === environment)
        .map((event) => event.event)
        .sort(),
    ).toEqual(["onboarding_started", "paylink_funnel"])
  }
  expect(JSON.stringify(backend.analyticsExports())).not.toMatch(/private|report_id/)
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

/** Clicks Report and returns how many requests the click sent. */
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

describe("Report button through real ingest, Postgres and the export worker", () => {
  it.each([
    ["staging", false],
    ["staging", true],
    ["production", false],
    ["production", true],
  ] as const)("stores the %s report with analytics consent %s", async (environment, consent) => {
    const { analytics, errors } = await wallet(environment, consent)
    expect(analytics.analyticsEnabled()).toBe(consent)
    const before = await backend.rows(environment)
    act(() =>
      errors.showReportableError(
        new TypeError("Failed to fetch alice@private.example"),
        "deposit:send",
      ),
    )
    expect(container.textContent).toContain(
      "The report includes your device type, OS, browser and passkey provider.",
    )
    expect(await clickReport()).toBe(1)
    const rows = await backend.rows(environment)
    expect(rows).toHaveLength(before.length + 1)
    const stored = rows.at(-1)!
    accepted.push([environment, stored.posthog_uuid])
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
    expect(stored.user_agent).toEqual(expect.any(String))
    expect(stored.env).toEqual(iphoneEnv)
    // The reader sees only the contract columns; the stored env is not among them.
    const visible = (await backend.visible(environment)).find((row) => row.id === stored.id)
    expect(Object.keys(visible ?? {}).sort()).toEqual([...contractColumns].sort())
    expect(visible).toMatchObject({
      title: stored.title,
      message: stored.message,
      detail: stored.detail,
      context: stored.context,
      session_id: stored.session_id,
      platform: stored.platform,
      app_version: stored.app_version,
      user_agent: stored.user_agent,
      created_at: stored.created_at,
      report_environment: environment,
    })

    const exported = await backend.waitForReportExport(environment, stored.posthog_uuid)
    expect(exported.properties).toMatchObject({
      report_id: stored.posthog_uuid,
      error_category: "network",
      metrics_environment: environment,
      platform: "web",
      app_version: "1.2.3",
      context: "deposit:send",
      export_version: 2,
      device_class: iphoneEnv.device_class,
      os: iphoneEnv.os,
      browser: iphoneEnv.browser,
      provider: iphoneEnv.provider,
    })
    expect(exported.properties).not.toHaveProperty("os_major")
    expect(exported.properties).not.toHaveProperty("browser_major")
    expect(exported.distinct_id).toBe(`error-report:${stored.posthog_uuid}`)
    expect(exported.timestamp).toBe(stored.created_at.toISOString())
    for (const secret of [
      "alice",
      "private.example",
      analytics.sessionId(),
      analytics.reportId(),
      analytics.baseMetricsId(),
    ]) {
      expect(JSON.stringify(exported)).not.toContain(secret)
    }
  })

  it("limits each restricted reader to its own environment's provider view", async () => {
    const insert = "INSERT INTO error_reports (title, message) VALUES ('reader', 'write')"
    for (const environment of reportEnvironments) {
      const other = environment === "staging" ? "production" : "staging"
      await expect(backend.readAs(environment, "SELECT * FROM error_reports")).rejects.toThrow(
        /permission denied/,
      )
      await expect(
        backend.readAs(environment, "SELECT * FROM cloud_console_error_reports", other),
      ).rejects.toThrow(/permission denied/)
      await expect(backend.readAs(environment, insert)).rejects.toThrow(/read-only transaction/)
      await expect(
        backend.readAs(environment, `BEGIN READ WRITE; ${insert}; COMMIT`),
      ).rejects.toThrow(/permission denied/)
    }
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
