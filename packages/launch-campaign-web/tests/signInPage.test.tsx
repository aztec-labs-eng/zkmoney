// @vitest-environment jsdom
// A browser that has signed in before but holds no session lands on the sign-in page, whose one
// action hands over to the wallet's sign-in and whose sign-up link opens the tag picker.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ fetchSession: vi.fn(), openWalletEnter: vi.fn() }))

vi.mock("../src/auth", () => ({ fetchSessionUser: h.fetchSession }))
vi.mock("../src/eligibility", () => ({ fetchClaimedRoles: vi.fn(async () => []) }))
vi.mock("../src/registration/handoff", async (orig) => ({
  ...(await orig<object>()),
  openWalletEnter: h.openWalletEnter,
}))
vi.mock("@obsidion/passkey-web", async (orig) => ({
  ...(await orig<object>()),
  currentDevicePosture: () => "phone",
  currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.4" }),
}))

const { AppProvider, useApp } = await import("../src/state/app")
const { SignIn } = await import("../src/screens/SignIn")
const { resetAllPersistence, setJoined, setReturning, isJoined } = await import("../src/mocks")

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
let state: ReturnType<typeof useApp>

function Probe({ children }: { children?: React.ReactNode }) {
  state = useApp()
  return <>{children}</>
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)))

const render = async (children?: React.ReactNode) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <Probe>{children}</Probe>
        </AppProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}

beforeEach(() => {
  resetAllPersistence()
  h.fetchSession.mockReset()
  h.openWalletEnter.mockReset()
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url)
      if (u.includes("/api/admission"))
        return { ok: true, json: async () => ({ status: "queued", queuePosition: 1, friendsReserved: 0 }) }
      if (u.includes("/api/invites/mine")) return { ok: true, json: async () => ({ links: [] }) }
      if (u.includes("/svc/usage")) return { ok: true, json: async () => ({}) }
      throw new Error(`unexpected fetch ${u}`)
    }),
  )
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("sign-in page", () => {
  it("a joined browser whose session is gone lands on sign-in, not the landing page", async () => {
    setJoined(true)
    h.fetchSession.mockResolvedValue(null)
    await render()
    expect(state.screen).toBe("signin")
    expect(isJoined()).toBe(false)
  })

  it("a browser that signed in before starts on sign-in when no session is restored", async () => {
    setReturning()
    h.fetchSession.mockResolvedValue(null)
    await render()
    expect(state.screen).toBe("signin")
  })

  it("a browser that never signed in starts on the landing page", async () => {
    h.fetchSession.mockResolvedValue(null)
    await render()
    expect(state.screen).toBe("landing")
  })

  it("the card's Sign in hands over to the wallet", async () => {
    setReturning()
    h.fetchSession.mockResolvedValue(null)
    await render(<SignIn />)
    expect(container.querySelector(".lcw-signin__title")?.textContent).toBe("Welcome back")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".lcw-signin__card .lcw-btn-gradient")!.click(),
    )
    expect(h.openWalletEnter).toHaveBeenCalledTimes(1)
  })

  it("names the tag a reminder email's claim link carried", async () => {
    setReturning()
    h.fetchSession.mockResolvedValue(null)
    await render(<SignIn claimTag="alice" />)
    expect(container.querySelector(".lcw-signin__claim")?.textContent).toBe("Sign in to claim @alice")
  })

  it("Sign up opens the tag picker", async () => {
    setReturning()
    h.fetchSession.mockResolvedValue(null)
    await render(<SignIn />)
    await act(async () => container.querySelector<HTMLButtonElement>(".lcw-signin__signup")!.click())
    await settle()
    expect(container.querySelector("input")).not.toBeNull()
  })
})
