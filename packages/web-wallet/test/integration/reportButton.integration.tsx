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

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"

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
  Object.defineProperty(navigator, "userAgent", { value: IPHONE, configurable: true })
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

describe("Report button through HTTP, Postgres and the capture worker", () => {
  it.each([false, true])(
    "delivers sanitized reports with analytics consent %s",
    async (consent) => {
      analytics.bindAnalyticsConsent(() => consent)
      expect(analytics.analyticsEnabled()).toBe(consent)
      backend.setAvailable(false)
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
      expect(container.textContent).toContain(
        "The report includes your device type, OS, browser and passkey provider.",
      )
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
      expect(stored.env).toEqual({
        device_class: "phone",
        os: "ios",
        os_major: 18,
        browser: "safari",
        browser_major: 26,
        provider: "unknown",
      })
      expect(await backend.flush()).toBe(0)
      expect((await backend.rows()).at(-1)!.posthog_delivered_at).toBeNull()
      backend.setAvailable(true)
      await backend.retry()
      expect(await backend.flush()).toBe(1)
      const exported = backend.captures.at(-1)!
      expect(exported.properties).toMatchObject({
        report_id: stored.posthog_uuid,
        error_category: "network",
        metrics_environment: "staging",
        platform: "web",
        app_version: "1.2.3",
        context: "deposit:send",
        export_version: 2,
        device_class: "phone",
        os: "ios",
        browser: "safari",
        provider: "unknown",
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
      expect((await backend.rows()).at(-1)!.posthog_delivered_at).not.toBeNull()
    },
  )
})
