import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { reportButtonServer } from "../../../backend/zkmoney-api/test/pg/reportButtonServer"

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
let analytics: typeof import("../../src/lib/analytics")
let errors: typeof import("../../src/errors/errorModal")
let Host: typeof import("../../src/errors/ErrorModalHost")["ErrorModalHost"]
let root: Root
let container: HTMLDivElement

beforeAll(async () => {
  backend = await reportButtonServer()
  vi.stubEnv("VITE_ZKMONEY_API_URL", backend.url)
  vi.stubEnv("VITE_APP_VERSION", "1.2.3")
  analytics = await import("../../src/lib/analytics")
  errors = await import("../../src/errors/errorModal")
  Host = (await import("../../src/errors/ErrorModalHost")).ErrorModalHost
})
afterAll(async () => {
  await backend?.close()
  vi.unstubAllEnvs()
})
beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(<Host />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("Report button through HTTP and Postgres", () => {
  it.each([false, true])("persists original reports with analytics consent %s", async (consent) => {
    analytics.bindAnalyticsConsent(() => consent)
    expect(analytics.analyticsEnabled()).toBe(consent)
    act(() =>
      errors.showReportableError(
        new TypeError("Failed to fetch alice@private.example"),
        "deposit:send",
      ),
    )
    const report = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Report",
    )!
    expect(report).toBeDefined()
    const realFetch = globalThis.fetch
    let request: Promise<Response> | undefined
    const observe = vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
      request = realFetch(...args)
      return request
    })
    try {
      await act(async () => {
        report.click()
        await request
      })
    } finally {
      observe.mockRestore()
    }
    expect(container.textContent).toContain("Sent")
    const rows = await backend.rows()
    const stored = rows.at(-1)!
    expect(stored.message).toContain("alice@private.example")
    expect(stored.session_id).toBe(analytics.reportId())
    expect(stored.session_id).not.toBe(analytics.sessionId())
    expect(stored).toMatchObject({
      title: "Unexpected error",
      context: "deposit:send",
      platform: "web",
      app_version: "1.2.3",
      report_environment: "staging",
      posthog_attempts: 0,
      posthog_delivered_at: null,
    })
    expect(stored.detail).toContain("TypeError: Failed to fetch alice@private.example")
  })
})
