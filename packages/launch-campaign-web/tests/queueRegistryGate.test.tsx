// @vitest-environment jsdom
//
// The queue page is where a signed-in user waits until their tag is on the Registry. A tag
// registered to their own account is the wallet's, so the shell hands over on arrival; anything
// short of that keeps the page.
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import type { TagRegistration } from "../src/registration/registryOwner"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const alice = () => ({
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "https://campaign.test/avatar.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
})

const state = vi.hoisted(() => ({
  screen: "queue" as "queue" | "landing",
  flow: null as string | null,
  admissionStatus: "queued",
  devWindowOpen: false,
  booting: false,
  user: null as ReturnType<typeof alice> | null,
  friendsReserved: 0,
  tagEarned: false,
}))
vi.mock("../src/state/app", () => ({
  useApp: () => state,
  AppProvider: ({ children }: { children: ReactNode }) => children,
}))
const bridge = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock("../src/registration/walletHandoff", () => ({
  openWalletHandoff: bridge.open,
  prepareWalletHandoff: vi.fn(),
}))
const metrics = vi.hoisted(() => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/lib/metrics", () => metrics)
const registry = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock("../src/registration/registryOwner", () => ({ readTagRegistration: registry.read }))
// The screens themselves are covered elsewhere; here only which one the shell shows matters.
vi.mock("../src/screens/Waitlist", () => ({ Waitlist: () => <div data-testid="waitlist" /> }))
vi.mock("../src/screens/Granted", () => ({ Granted: () => <div data-testid="granted" /> }))
vi.mock("../src/screens/TagClaimed", () => ({ TagClaimed: () => <div data-testid="claimed" /> }))
vi.mock("../src/screens/Landing", () => ({ Landing: () => <div data-testid="landing" /> }))
vi.mock("../src/screens/Verified", () => ({ Verified: () => null }))
vi.mock("../src/flows/VerifyFlow", () => ({ VerifyFlow: () => null }))
vi.mock("../src/flows/InviteFlow", () => ({ InviteFlow: () => null }))
vi.mock("../src/flows/NotificationsFlow", () => ({ NotificationsFlow: () => null }))
vi.mock("../src/dev/DevPanel", () => ({ DevPanel: () => null }))
vi.mock("../src/dev/DevWindow", () => ({ DevWindow: () => null }))

const { App } = await import("../src/App")

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  state.screen = "queue"
  state.flow = null
  state.booting = false
  state.user = alice()
  state.tagEarned = false
  state.admissionStatus = "queued"
  state.friendsReserved = 0
  metrics.ping.mockReset()
  bridge.open.mockReset()
  registry.read.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const departure = (screen: string) => ({ trigger: "auto", account: "existing", screen })

async function show(registration: TagRegistration) {
  registry.read.mockResolvedValue(registration)
  await act(async () => root.render(<App />))
  // The read settles after the render.
  await act(async () => {})
}

describe("the queue page and the Registry", () => {
  it("hands a registered tag straight to the wallet", async () => {
    state.tagEarned = true
    await show("registered")

    expect(registry.read).toHaveBeenCalledWith("alice")
    // Nobody clicked: an automatic departure of an existing account, from the screen showing.
    expect(bridge.open.mock.calls).toEqual([["alice", true, departure("tag_reserved")]])
  })

  it("reports the automatic departure from the granted and Tag Claimed screens", async () => {
    state.admissionStatus = "granted"
    await show("registered")
    expect(bridge.open.mock.calls).toEqual([["alice", false, departure("granted")]])

    act(() => root.unmount())
    bridge.open.mockReset()
    root = createRoot(container)
    state.admissionStatus = "queued"
    state.friendsReserved = FRIENDS_FOR_FREE_TAG
    await show("registered")
    expect(bridge.open.mock.calls).toEqual([["alice", false, departure("tag_claimed")]])
  })

  it("keeps the queue page while the tag is only reserved", async () => {
    await show("unregistered")

    expect(bridge.open).not.toHaveBeenCalled()
    expect(metrics.ping).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="waitlist"]')).not.toBeNull()
  })

  // A lapsed hold leaves the handle on this session while another account registers the tag.
  it("keeps the queue page when another account registered the tag", async () => {
    await show("taken")

    expect(bridge.open).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="waitlist"]')).not.toBeNull()
  })

  it("keeps the queue page when the chain cannot be read", async () => {
    await show("unknown")

    expect(bridge.open).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="waitlist"]')).not.toBeNull()
  })

  it("reports a check that cannot run, keeps the page, and asks again on return", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    registry.read.mockRejectedValueOnce(new Error("VITE_CONFIG_PROFILE_URL is not set"))
    await act(async () => root.render(<App />))
    await act(async () => {})

    expect(error).toHaveBeenCalledWith("[queue] registered-tag check failed", expect.any(Error))
    expect(container.querySelector('[data-testid="waitlist"]')).not.toBeNull()

    registry.read.mockResolvedValue("registered")
    await returnToTab()
    expect(bridge.open).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it("asks nothing for a signed-out visitor or while a sheet is open", async () => {
    state.user = null
    await show("registered")
    expect(registry.read).not.toHaveBeenCalled()

    state.user = alice()
    state.flow = "invite"
    await act(async () => root.render(<App />))
    await act(async () => {})
    await returnToTab()
    expect(registry.read).not.toHaveBeenCalled()
    expect(bridge.open).not.toHaveBeenCalled()
  })
})

async function returnToTab() {
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await act(async () => {})
}

// The tag registers from the wallet, often in another tab or on another device.
describe("a tag that registers while the page is open", () => {
  it("is handed over when the user returns to the tab", async () => {
    await show("unregistered")
    expect(bridge.open).not.toHaveBeenCalled()

    registry.read.mockResolvedValue("registered")
    await returnToTab()

    expect(registry.read).toHaveBeenCalledTimes(2)
    expect(bridge.open).toHaveBeenCalledTimes(1)
    expect(bridge.open).toHaveBeenCalledWith("alice", false, departure("tag_reserved"))
  })

  it("is handed over once, however often the user returns", async () => {
    await show("registered")
    await returnToTab()
    await returnToTab()

    expect(registry.read).toHaveBeenCalledTimes(1)
    expect(bridge.open).toHaveBeenCalledTimes(1)
  })

  it("asks one read at a time", async () => {
    await show("unregistered")
    registry.read.mockReturnValue(new Promise(() => {}))
    await returnToTab()
    await returnToTab()

    expect(registry.read).toHaveBeenCalledTimes(2)
  })

  it("asks nothing while the tab is hidden", async () => {
    await show("unregistered")
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    await returnToTab()
    hidden.mockRestore()

    expect(registry.read).toHaveBeenCalledTimes(1)
  })
})
