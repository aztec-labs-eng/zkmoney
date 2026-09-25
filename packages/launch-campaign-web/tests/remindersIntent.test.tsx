// @vitest-environment jsdom
//
// The unsubscribe page links back to `/?reminders=on`. The reminder options open once the signed-in
// reservation shows — right away for a live session, after the wallet sign-in round trip otherwise —
// and never again after they are dismissed.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WaitlistUser } from "../src/mocks"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ fetchSession: vi.fn() }))
vi.mock("../src/auth", () => ({ fetchSessionUser: h.fetchSession, saveContactEmail: vi.fn() }))
vi.mock("../src/eligibility", () => ({ fetchClaimedRoles: vi.fn(async () => []) }))
vi.mock("../src/invites", () => ({
  prefetchInviteLinks: vi.fn(async () => null),
  resetInviteLinks: vi.fn(),
}))
vi.mock("../src/state/useAdmission", () => ({
  useAdmission: () => ({
    admissionStatus: "queued",
    queuePosition: null,
    friendsReserved: 0,
    settled: true,
    setAdmissionStatus: vi.fn(),
  }),
  useInvalidateAdmission: () => vi.fn(),
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/registration/walletBridge", () => ({
  openWalletHandoff: vi.fn(),
  mountWalletBridge: vi.fn(),
}))
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))
vi.mock("../src/dev/DevPanel", () => ({ DevPanel: () => null }))
vi.mock("../src/dev/DevWindow", () => ({ DevWindow: () => null }))

const { App } = await import("../src/App")
const { captureRemindersIntent } = await import("../src/reminders")
const { resetAllPersistence, setJoined, setReturning } = await import("../src/mocks")

const USER: WaitlistUser = {
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "https://campaign.test/avatar.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
}
const SHEET_TITLE = "How should we remind you before your reservation ends?"

let container: HTMLDivElement
let root: Root
let fetchCalls: string[]

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)))

/** One page load: the pre-render capture, then the shell. */
async function load(url: string) {
  window.history.replaceState(null, "", url)
  captureRemindersIntent()
  root = createRoot(container)
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>,
    ),
  )
  await settle()
}

/** Leaving the page: the wallet hand-off or a reload. */
const leave = () => act(() => root.unmount())

const sheetOpen = () => container.textContent?.includes(SHEET_TITLE) ?? false
const click = (selector: string) =>
  act(async () => container.querySelector<HTMLElement>(selector)!.click())
const clickText = (text: string) =>
  act(async () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!.click(),
  )

beforeEach(() => {
  resetAllPersistence()
  sessionStorage.clear()
  h.fetchSession.mockReset()
  fetchCalls = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetchCalls.push(String(url))
      return new Response(null, { status: 204 })
    }),
  )
  container = document.createElement("div")
  document.body.appendChild(container)
})

afterEach(() => {
  leave()
  container.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, "", "/")
})

describe("?reminders=on", () => {
  it("opens the reminder options once for a live session; dismissed, they stay closed", async () => {
    setJoined(true)
    h.fetchSession.mockResolvedValue(USER)
    await load("/?reminders=on")
    expect(window.location.search).toBe("")
    expect(sheetOpen()).toBe(true)

    await clickText("I’ll do this later")
    expect(sheetOpen()).toBe(false)
    // A session refresh re-renders the dashboard; nothing reopens.
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    await settle()
    expect(sheetOpen()).toBe(false)

    // Opening the sheet asks for nothing by itself.
    expect(fetchCalls.some((u) => u.includes("/api/reminders"))).toBe(false)

    // The deadline pill still opens them by hand.
    await click(".lcw-claim-until")
    expect(sheetOpen()).toBe(true)
  })

  it("does not reopen on a reload after the dismissal", async () => {
    setJoined(true)
    h.fetchSession.mockResolvedValue(USER)
    await load("/?reminders=on")
    await clickText("I’ll do this later")
    leave()

    await load(window.location.pathname + window.location.search)
    expect(sheetOpen()).toBe(false)
  })

  it("survives the wallet sign-in round trip and opens once the session is in", async () => {
    setReturning()
    h.fetchSession.mockResolvedValue(null)
    await load("/?reminders=on")
    expect(container.querySelector(".lcw-signin__title")?.textContent).toBe("Welcome back")
    expect(sheetOpen()).toBe(false)
    leave()

    // The wallet returns to `/` (the gate strips its proof and sets the joined flag).
    setJoined(true)
    h.fetchSession.mockResolvedValue(USER)
    await load("/")
    expect(sheetOpen()).toBe(true)

    await clickText("I’ll do this later")
    leave()
    await load("/")
    expect(sheetOpen()).toBe(false)
  })

  it("an arrival without the flag opens nothing", async () => {
    setJoined(true)
    h.fetchSession.mockResolvedValue(USER)
    await load("/")
    expect(container.querySelector(".lcw-waitlist")).not.toBeNull()
    expect(sheetOpen()).toBe(false)
  })
})
