/** The phone hand-off's counts, through the real sign-up channel with fetch stubbed. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { LaptopCreation } from "@obsidion/passkey-web"

const API = "https://api.test"
const UA = {
  linuxFirefox: "Mozilla/5.0 (X11; Linux x86_64; rv:160.0) Gecko/20100101 Firefox/160.0",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:160.0) Gecko/20100101 Firefox/160.0",
}
const NOT_LOCAL: LaptopCreation = { local: false, chromeTip: "gpm" }
const WINDOWS_CHROME: LaptopCreation = {
  local: true,
  os: "windows",
  row: "windowsChrome",
  managers: ["gpm"],
  withdrawn: [],
}

let fetchSpy: MockInstance<typeof fetch>

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv("VITE_ZKMONEY_API_URL", API)
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
})

afterEach(() => {
  fetchSpy.mockRestore()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const load = () => import("../../../src/features/identity/phoneHandoffTelemetry")
const as = (userAgent: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
const sent = () =>
  fetchSpy.mock.calls.map(([url, init]) => ({
    url,
    credentials: init?.credentials,
    body: JSON.parse(init?.body as string),
  }))

describe("phone hand-off telemetry", () => {
  it("counts every re-opened sheet the card leads, with no identifier, whatever consent says", async () => {
    as(UA.linuxFirefox)
    const { bindAnalyticsConsent, fireOnboardingEvent } = await import("../../../src/lib/analytics")
    const consent = vi.fn(() => false)
    bindAnalyticsConsent(consent)
    const { phoneHandoffReopened } = await load()
    phoneHandoffReopened(NOT_LOCAL, "unfinished", fireOnboardingEvent)
    phoneHandoffReopened(NOT_LOCAL, "unfinished", fireOnboardingEvent)
    expect(sent()).toEqual(
      Array(2).fill({
        url: `${API}/events`,
        credentials: "omit",
        body: {
          event: "onboarding_phone_handoff_shown",
          platform: "web-signup",
          app_version: "dev",
          props: { os: "linux" },
        },
      }),
    )
    expect(consent).not.toHaveBeenCalled()
  })

  it("counts nothing where the sheet re-opens without the card", async () => {
    const { phoneHandoffReopened } = await load()
    const fire = vi.fn()
    as(UA.linuxFirefox)
    phoneHandoffReopened(NOT_LOCAL, "blocked", fire)
    as(UA.windowsEdge)
    phoneHandoffReopened(WINDOWS_CHROME, "unfinished", fire)
    as(UA.mac)
    phoneHandoffReopened(NOT_LOCAL, "unfinished", fire)
    expect(fire).not.toHaveBeenCalled()
  })

  it("counts every tap with its control", async () => {
    as(UA.windowsEdge)
    const { phoneHandoffTapped } = await load()
    phoneHandoffTapped("phone_link")
    phoneHandoffTapped("copy_link")
    phoneHandoffTapped("security_key")
    expect(sent().map((s) => [s.body.event, s.body.props])).toEqual([
      ["onboarding_phone_handoff_exit", { os: "windows", control: "phone_link" }],
      ["onboarding_phone_handoff_exit", { os: "windows", control: "copy_link" }],
      ["onboarding_phone_handoff_exit", { os: "windows", control: "security_key" }],
    ])
  })
})
