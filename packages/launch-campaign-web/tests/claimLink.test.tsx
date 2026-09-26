// @vitest-environment jsdom
//
// A reminder email's claim link (`claimCtaUrl`) opened in a browser. With the campaign session for
// that tag the reservation shows; without it, or with another account's session, the landing page
// never paints and the tag goes to the wallet's claim hand-off, once the click is counted.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claimCtaUrl } from "../src/api/reminders"
import type { WaitlistUser } from "../src/mocks"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  fetchSession: vi.fn(),
  dev: true,
  claimedRoles: vi.fn(async () => []),
  prefetchLinks: vi.fn(async () => null),
}))
vi.mock("../src/mocks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/mocks")>()
  return {
    ...actual,
    get DEV_TOOLS_ENABLED() {
      return h.dev
    },
  }
})
vi.mock("../src/auth", () => ({ fetchSessionUser: h.fetchSession, saveContactEmail: vi.fn() }))
vi.mock("../src/eligibility", () => ({ fetchClaimedRoles: h.claimedRoles }))
vi.mock("../src/invites", () => ({
  prefetchInviteLinks: h.prefetchLinks,
  resetInviteLinks: vi.fn(),
  arrivedViaInvite: () => false,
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
vi.mock("../src/registration/registryOwner", () => ({
  readTagRegistration: vi.fn(async () => "unregistered"),
}))
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))
vi.mock("../src/dev/DevPanel", () => ({ DevPanel: () => null }))
vi.mock("../src/dev/DevWindow", () => ({ DevWindow: () => null }))

const { App } = await import("../src/App")
const { captureTrafficSource } = await import("../src/lib/trafficSource")
const { resetPingDedupe } = await import("../src/lib/metrics")
const {
  getLastUserHandle,
  getVerifiedRoles,
  isJoined,
  resetAllPersistence,
  setJoined,
  setLastUserHandle,
  setVerifiedRoles,
} = await import("../src/mocks")
const { walletHandoffUrl } = await import("../src/registration/handoff")
const { rpId } = await import("../src/registration/campaignAccount")

const USER: WaitlistUser = {
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "https://campaign.test/avatar.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
}
const WALLET = "https://wallet.staging.zk.money"

let container: HTMLDivElement
let root: Root
/** Pings and navigations, in the order they left the page. */
let order: string[]
const assign = vi.fn((url: string) => order.push(`open ${url}`))
const realLocation = window.location

/** One page load at `url`: the pre-render capture main.tsx runs, then the shell. */
async function arrive(url: string) {
  const { pathname, search } = new URL(url)
  window.history.replaceState(null, "", pathname + search)
  resetPingDedupe()
  captureTrafficSource()
  root = createRoot(container)
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>,
    ),
  )
  await act(async () => new Promise((r) => setTimeout(r, 20)))
}

const pings = () => order.filter((o) => o.startsWith("ping ")).map((o) => o.slice(5))

beforeEach(() => {
  resetAllPersistence()
  h.fetchSession.mockReset()
  h.claimedRoles.mockClear()
  h.prefetchLinks.mockClear()
  h.dev = true
  order = []
  assign.mockClear()
  vi.stubEnv("VITE_WALLET_URL", WALLET)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { event?: string }) : {}
      if (body.event) order.push(`ping ${body.event}`)
      return new Response(null, { status: 204 })
    }),
  )
  // Location's own members are non-configurable, so the stub proxies an empty target.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new Proxy({} as Location, {
      get: (_, key) => {
        if (key === "assign") return assign
        const value = Reflect.get(realLocation, key, realLocation)
        return typeof value === "function" ? value.bind(realLocation) : value
      },
    }),
  })
  container = document.createElement("div")
  document.body.appendChild(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(window, "location", { configurable: true, value: realLocation })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  window.history.replaceState(null, "", "/")
})

describe("a reminder email's claim link", () => {
  it.each([
    ["never joined", false],
    ["joined before", true],
  ])(
    "without a session (%s) hands the tag to the wallet's claim after the click is counted",
    async (_, joined) => {
      setJoined(joined)
      h.fetchSession.mockResolvedValue(null)
      await arrive(claimCtaUrl("https://launch.zk.money", "alice"))

      expect(assign).toHaveBeenCalledTimes(1)
      const opened = assign.mock.calls[0][0]
      expect(opened).toBe(walletHandoffUrl("alice"))
      const url = new URL(opened)
      expect(url.origin + url.pathname).toBe(`${WALLET}/claim/alice`)
      expect(Object.fromEntries(url.searchParams)).toEqual({
        entry: "passkey",
        src: "campaign",
        rp: rpId(),
      })
      expect(order).toEqual(["ping campaign_reminder_clicked", `open ${opened}`])
      // The landing page never painted; Back from the wallet lands on the site, not the link.
      expect(container.querySelector(".lcw-landing")).toBeNull()
      expect(container.querySelector(".lcw-signing-in")).not.toBeNull()
      expect(new URLSearchParams(realLocation.search).has("claim")).toBe(false)
    },
  )

  it("with a session shows the reservation and hands nothing over", async () => {
    h.fetchSession.mockResolvedValue(USER)
    await arrive(claimCtaUrl("https://launch.zk.money", "alice"))
    expect(container.querySelector(".lcw-waitlist")).not.toBeNull()
    expect(assign).not.toHaveBeenCalled()
    expect(pings()[0]).toBe("campaign_reminder_clicked")
  })

  it("matches the session's handle regardless of the link's letter case", async () => {
    h.fetchSession.mockResolvedValue(USER)
    await arrive(claimCtaUrl("https://launch.zk.money", "Alice"))
    expect(container.querySelector(".lcw-waitlist")).not.toBeNull()
    expect(assign).not.toHaveBeenCalled()
  })

  it.each([
    ["never joined", false, null],
    ["joined as the session's account", true, "bob"],
    ["joined as the link's account", true, "alice"],
  ])(
    "with another account's session (%s) hands the link's tag over and adopts nothing",
    async (_, joined, lastHandle) => {
      setJoined(joined)
      if (lastHandle) {
        setLastUserHandle(lastHandle)
        setVerifiedRoles(["past-zk-user"])
      }
      const local = () => [isJoined(), getLastUserHandle(), getVerifiedRoles()]
      const before = local()
      h.fetchSession.mockResolvedValue({ ...USER, handle: "bob", tag: "bob.zk.money" })
      await arrive(claimCtaUrl("https://launch.zk.money", "alice"))

      expect(order).toEqual(["ping campaign_reminder_clicked", `open ${walletHandoffUrl("alice")}`])
      expect(container.querySelector(".lcw-waitlist")).toBeNull()
      expect(container.querySelector(".lcw-landing")).toBeNull()
      expect(container.querySelector(".lcw-signing-in")).not.toBeNull()
      expect(container.textContent).not.toContain("bob")
      expect(new URLSearchParams(realLocation.search).has("claim")).toBe(false)
      expect(h.claimedRoles).not.toHaveBeenCalled()
      expect(h.prefetchLinks).not.toHaveBeenCalled()
      expect(local()).toEqual(before)
    },
  )

  it("a production shell that cannot reach the API still hands the tag over", async () => {
    h.dev = false
    h.fetchSession.mockRejectedValue(new Error("offline"))
    await arrive(claimCtaUrl("https://launch.zk.money", "alice"))
    expect(assign.mock.calls).toEqual([[walletHandoffUrl("alice")]])
    expect(container.querySelector(".lcw-landing")).toBeNull()
  })

  it("a claim value that is not a bare tag is the ordinary landing page", async () => {
    h.fetchSession.mockResolvedValue(null)
    await arrive("https://launch.zk.money/?claim=Not%20A%20Tag")
    expect(assign).not.toHaveBeenCalled()
    expect(container.querySelector(".lcw-landing")).not.toBeNull()
    expect(pings()).toEqual(["campaign_landing_view"])
  })

  it("an ordinary visit with a session shows the reservation and hands nothing over", async () => {
    h.fetchSession.mockResolvedValue(USER)
    await arrive("https://launch.zk.money/")
    expect(container.querySelector(".lcw-waitlist")).not.toBeNull()
    expect(assign).not.toHaveBeenCalled()
    expect(pings()).not.toContain("campaign_reminder_clicked")
  })
})
