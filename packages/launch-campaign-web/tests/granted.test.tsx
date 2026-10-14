// @vitest-environment jsdom
//
// Granted prices the deposit off the derived earned flag: the session, a recorded eligibility
// claim and the polled friends count are one server fact, so any one of them earns the tag.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import { deriveTagEarned } from "../src/registration/tagEarned"
import type { RoleId } from "../src/mocks"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
  user: {
    handle: "alice",
    tag: "alice.zk.money",
    avatarUrl: "https://campaign.test/avatar.png",
    inviteCountGeneral: 0,
    inviteCountShareOnX: 0,
    tagEarned: false,
  },
  verifiedRoles: [] as RoleId[],
  friendsReserved: 0,
  tagEarned: false,
}))
vi.mock("../src/state/app", () => ({ useApp: () => state }))
const bridge = vi.hoisted(() => ({ open: vi.fn(), mount: vi.fn() }))
vi.mock("../src/registration/walletHandoff", () => ({
  openWalletHandoff: bridge.open,
  prepareWalletHandoff: bridge.mount,
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
/** The departure Launch app reports: a claim hand-off from Granted on `kind`'s route. */
const launch_ = (kind: string) => ({ trigger: "click", account: "new", screen: "granted", kind })
// Canvas confetti has no bearing on the price and jsdom has no 2d context.
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))

const { Granted } = await import("../src/screens/Granted")
const { depositAmount } = await import("../src/registration/registrationFee")

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  state.user = {
    handle: "alice",
    tag: "alice.zk.money",
    avatarUrl: "https://campaign.test/avatar.png",
    inviteCountGeneral: 0,
    inviteCountShareOnX: 0,
    tagEarned: false,
  }
  state.verifiedRoles = []
  state.friendsReserved = 0
  bridge.open.mockReset()
  localStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// The provider derives the flag the screen reads; these cases set the three signals and let the
// real helper decide.
const render = async () => {
  state.tagEarned = deriveTagEarned(
    state.user.tagEarned,
    state.verifiedRoles,
    state.friendsReserved,
  )
  await act(async () => root.render(<Granted />))
}
const launch = () =>
  act(() => {
    ;[...container.querySelectorAll("button")]
      .find((b) => b.className.includes("lcw-granted__launch"))!
      .click()
  })

describe("Granted", () => {
  it("quotes the standard deposit and hands off without the earned hint", async () => {
    await render()
    expect(container.textContent).toContain(depositAmount("standard"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", false, launch_("standard"))
  })

  it("quotes the earned deposit once the session says the tag is earned", async () => {
    state.user = { ...state.user, tagEarned: true }
    await render()
    // Both routes ask the same deposit; the route still rides the hand-off.
    expect(container.textContent).toContain(depositAmount("earned_tag"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", true, launch_("earned_tag"))
  })

  it("quotes the earned deposit off a verified past zk.money role alone", async () => {
    state.verifiedRoles = ["past-zk-user"]
    await render()
    expect(container.textContent).toContain(depositAmount("earned_tag"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", true, launch_("earned_tag"))
  })

  it("quotes the earned deposit off the polled friends count alone", async () => {
    state.friendsReserved = FRIENDS_FOR_FREE_TAG
    await render()
    expect(container.textContent).toContain(depositAmount("earned_tag"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", true, launch_("earned_tag"))
  })

  it("stays standard one friend short of the threshold", async () => {
    state.friendsReserved = FRIENDS_FOR_FREE_TAG - 1
    await render()
    expect(container.textContent).toContain(depositAmount("standard"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", false, launch_("standard"))
  })
})
