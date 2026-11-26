/**
 * The all-user daily count: one identifier-free ping per browser per UTC day, once a wallet that
 * holds an account has opened, whatever the consent answer and never in demo mode.
 */
import { memoryBackend, openDatabase, startRuntime } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { later, sessions, table } from "../../../front-core/test/engine/taskTable"
import { currentSession } from "../../src/session/currentSession"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
const { appVersion, createAnalytics } = await import("../../src/lib/analytics")
const { captureLanding } = await import("../../src/lib/trafficSource")
const { resetDemoFlagForTests } = await import("../../src/dev/demoFlag")
const { walletOpenedReport } = await import(
  "@obsidion/wallet-features/flows/identity/walletOpenedReport"
)
const { markWalletOpened } = await import("../../src/platform/storage/deviceKeys")
const analytics = createAnalytics(captureLanding())
const { telemetry } = (await import("../../src/app/browserHost")).browserHost(
  currentSession(),
  analytics,
)
const ends: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  fetchSpy.mockClear()
  analytics.bindConsent(() => false)
})
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
})

/**
 * One browser's page loads over its wallet database, each a session whose account opens on `open`
 * and whose first balance never shows.
 */
function browser() {
  const h = sessions(startRuntime, {
    after: () => new Promise<boolean>(() => {}),
    reached: () => false,
  })
  ends.push(h.end)
  const backend = memoryBackend()
  const account = later<ObsidionAccount>("account")
  const clock = { now: Date.parse("2026-11-18T08:00:00Z") }
  h.tasks.push(
    walletOpenedReport({
      account: account.service,
      database: openDatabase(backend),
      now: () => clock.now,
      telemetry,
      markWalletOpened,
    }),
  )
  const reload = (at?: string) => () => {
    h.stop()
    if (at) clock.now = Date.parse(at)
    h.start()
  }
  return { ...h, backend, reload, open: () => account.ready({} as ObsidionAccount) }
}

const pings = () => fetchSpy.mock.calls.length

describe("walletOpenedReport", () => {
  it("pings once a UTC day, once a session's account opens", async () => {
    const b = browser()
    await table(
      [
        ["a page load, its account still locked", b.start, 60_000, 0],
        ["the account opens", b.open, 60_000, 1],
        ["a page load late the same UTC day", b.reload("2026-11-18T23:59:59Z"), 60_000, 1],
        ["a page load just past midnight UTC", b.reload("2026-11-19T00:00:01Z"), 60_000, 2],
      ],
      pings,
    )
  })

  it.each([
    ["consent granted", true, false, 1],
    ["consent declined", false, false, 1],
    ["demo mode", true, true, 0],
  ])(
    "sends only its name and closed envelope, with no cookie: %s",
    async (_, granted, demo, sent) => {
      analytics.bindConsent(() => granted)
      if (demo) window.history.replaceState({}, "", "/?demo=activity")
      resetDemoFlagForTests()
      try {
        const b = browser()
        b.open()
        await table([["the wallet opens", b.start, 60_000, sent]], pings)
      } finally {
        window.history.replaceState({}, "", "/")
        sessionStorage.removeItem("webwallet.demo")
        resetDemoFlagForTests()
      }
      for (const [url, init] of fetchSpy.mock.calls) {
        expect(url).toBe("https://api.test/events")
        expect(init).toMatchObject({ method: "POST", credentials: "omit" })
        expect(JSON.parse(String(init?.body))).toEqual({
          event: "wallet_opened",
          platform: "web-signup",
          app_version: appVersion,
        })
      }
    },
  )

  it.each(["reads", "commits"] as const)(
    "still sends once per page load when the database %s fail",
    async (failing) => {
      const b = browser()
      b.backend.failing[failing] = true
      b.open()
      await table(
        [
          ["the wallet opens", b.start, 60_000, 1],
          ["it stays open an hour", () => {}, 3_600_000, 1],
          ["the next page load, the same day", b.reload(), 60_000, 2],
        ],
        pings,
      )
    },
  )
})
