import { Network } from "@obsidion/core/constants"
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  contractColumns,
  reportButtonServer,
  reportEnvironments,
  type ReportEnvironment,
} from "../../../backend/zkmoney-api/test/support/reportButtonServer"

vi.mock("../../src/ui/parts/hooks", () => ({ useCopy: () => ({ copied: false, copy: vi.fn() }) }))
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
  os_major: 26,
  browser: "safari",
  browser_major: 26,
  provider: "unknown",
}

let backend: Awaited<ReturnType<typeof reportButtonServer>>
let root: Root | undefined
let container: HTMLDivElement
/** Accepted report row IDs and their report-scoped client IDs. */
const accepted: { environment: ReportEnvironment; id: string; sessionId: string }[] = []

beforeAll(async () => {
  Object.defineProperty(navigator, "userAgent", { value: IPHONE, configurable: true })
  backend = await reportButtonServer()
})
afterAll(async () => {
  if (!backend) return
  try {
    await backend.drain()
    for (const environment of reportEnvironments) {
      const rows = await backend.rows(environment)
      expect(rows.map((row) => row.id)).toEqual(
        accepted.filter((report) => report.environment === environment).map((report) => report.id),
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
    vi.unstubAllEnvs()
  }
  expect(backend.exported().every((event) => event.environment)).toBe(true)
  expect(backend.reportExports()).toEqual([])
  for (const environment of reportEnvironments) {
    expect(
      backend
        .analyticsExports()
        .filter((event) => event.environment === environment)
        .map((event) => event.event)
        .sort(),
    ).toEqual(["paylink_funnel", "send_submitted"])
  }
  const exported = JSON.stringify(backend.exported())
  expect(exported).not.toMatch(/private|report_id/)
  for (const { sessionId } of accepted) expect(exported).not.toContain(sessionId)
})
beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container.remove()
  window.history.replaceState({}, "", "/")
  window.sessionStorage.removeItem("webwallet.demo")
})

async function wallet(environment: ReportEnvironment, consent: boolean) {
  vi.resetModules()
  vi.stubEnv("VITE_ZKMONEY_API_URL", backend.urls[environment])
  vi.stubEnv("VITE_APP_VERSION", "1.2.3")
  const { AnalyticsContext, createAnalytics } = await import("../../src/lib/analytics")
  const { createDemoMode, DemoModeContext } = await import("../../src/dev/demoFlag")
  const { captureLanding } = await import("../../src/lib/trafficSource")
  const { createErrorModal, ErrorModalContext } = await import("../../src/errors/errorModal")
  const Host = (await import("../../src/errors/ErrorModalHost")).ErrorModalHost
  const demo = createDemoMode()
  const analytics = createAnalytics(captureLanding(Date.now()), demo)
  analytics.bindConsent(() => consent)
  const errors = createErrorModal(analytics.passkeys.tracker)
  // Its own root, from the same module registry as the host, so the host sees the root's layers.
  const page = (await import("../support/uiRoot")).uiRoot(container)
  root = page
  act(() =>
    page.render(
      <DemoModeContext.Provider value={demo}>
        <AnalyticsContext.Provider value={analytics}>
          <ErrorModalContext.Provider value={errors}>
            <Host
              network={Network.SANDBOX}
              clock={{ now: () => 0, seconds: { get: () => 0, subscribe: () => () => {} } }}
            />
          </ErrorModalContext.Provider>
        </AnalyticsContext.Provider>
      </DemoModeContext.Provider>,
    ),
  )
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
      // The request follows the stack parser, which loads on the click.
      await vi.dynamicImportSettled()
      await request
    })
    requests = observe.mock.calls.length
  } finally {
    observe.mockRestore()
  }
  expect(container.textContent).toContain("Sent")
  return requests
}

describe("Report button through real ingest and Postgres", () => {
  it.each([
    ["staging", false],
    ["staging", true],
    ["production", false],
    ["production", true],
  ] as const)("stores the %s report with analytics consent %s", async (environment, consent) => {
    const { analytics, errors } = await wallet(environment, consent)
    expect(analytics.enabled()).toBe(consent)
    const before = await backend.rows(environment)
    act(() => errors.report(new TypeError("Failed to fetch alice@private.example"), "deposit:send"))
    expect(container.textContent).toContain(
      "The report includes your device type, OS, browser and passkey provider.",
    )
    expect(await clickReport()).toBe(1)
    const rows = await backend.rows(environment)
    expect(rows).toHaveLength(before.length + 1)
    const stored = rows.at(-1)!
    accepted.push({ environment, id: stored.id, sessionId: stored.session_id })
    expect(stored.session_id).toBe(analytics.reportId())
    expect(stored.session_id).not.toBe(analytics.sessionId())
    expect(stored).toMatchObject({
      title: "Unexpected error",
      message: "Failed to fetch [email]",
      context: "deposit:send",
      platform: "web",
      app_version: "1.2.3",
      report_environment: environment,
    })
    // The stack arrives as frames, with no message in it.
    expect(stored.detail).toMatch(/^TypeError\n {4}at /)
    expect(JSON.stringify(stored)).not.toContain("private.example")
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
    act(() => errors.report(new Error("demo fixture"), "deposit:send"))
    expect(await clickReport()).toBe(0)
    expect(await backend.rows("staging")).toEqual(before)
  })
})
