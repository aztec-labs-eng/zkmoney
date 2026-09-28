// @vitest-environment jsdom
//
// A signed-in user who wants another tag leaves the account here: the landing page paints at once
// and the campaign session ends behind it.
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

const session = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock("../src/auth", () => ({ fetchSessionUser: session.fetch }))
vi.mock("../src/eligibility", () => ({
  ROLE_CATEGORY: { "past-zk-user": 1 },
  devLatency: vi.fn(),
  devSignOutcome: () => null,
  ensureFreshChecker: vi.fn(),
  fetchClaimedRoles: vi.fn(async () => []),
  isAddressKnownClaimed: () => false,
  isNullifierClaimed: vi.fn(),
  lookupEligibleRoles: vi.fn(),
  prefetchEligibilityTree: vi.fn(),
  rememberClaimedAddress: vi.fn(),
  submitClaim: vi.fn(),
}))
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

const { AppProvider, useApp } = await import("../src/state/app")
const { Waitlist } = await import("../src/screens/Waitlist")
const { isJoined, setJoined } = await import("../src/mocks")

const user: WaitlistUser = {
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "https://campaign.test/avatar.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
}

/** What the shell would show: the screen the state names. */
function ScreenProbe() {
  const { screen, user } = useApp()
  return <div data-testid="probe" data-screen={screen} data-user={user?.handle ?? ""} />
}

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
const signOutRequests: { method?: string; path: string }[] = []
beforeEach(() => {
  localStorage.clear()
  setJoined(true)
  signOutRequests.length = 0
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  session.fetch.mockReset().mockResolvedValue(user)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      if (url.pathname === "/api/auth/sign-out") {
        signOutRequests.push({ method: init?.method, path: url.pathname })
        return new Response("{}", { status: 200 })
      }
      return new Response("{}", { status: 404 })
    }),
  )
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  queryClient.clear()
  container.remove()
  vi.unstubAllGlobals()
})

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

describe("Pick a different tag", () => {
  it("signs out and lands on the landing page", async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppProvider>
            <Waitlist />
            <ScreenProbe />
          </AppProvider>
        </QueryClientProvider>,
      ),
    )
    await flush()
    expect(container.querySelector(".lcw-waitlist")).not.toBeNull()
    const link = container.querySelector<HTMLButtonElement>(".lcw-switch-tag")!
    expect(link.textContent).toBe("Pick a different tag")

    await act(async () => link.click())
    await flush()

    const probe = container.querySelector<HTMLElement>('[data-testid="probe"]')!
    expect(probe.dataset.screen).toBe("landing")
    expect(probe.dataset.user).toBe("")
    expect(container.querySelector(".lcw-waitlist")).toBeNull()
    expect(isJoined()).toBe(false)
    expect(signOutRequests).toHaveLength(1)
    expect(signOutRequests[0]).toEqual({ method: "POST", path: "/api/auth/sign-out" })
  })
})
