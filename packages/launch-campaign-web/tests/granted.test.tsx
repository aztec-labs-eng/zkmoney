// @vitest-environment jsdom
//
// Granted prices the deposit off the session's `tagEarned` and nothing else: not the invite
// tallies, not a verified role, not a stored reservation.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"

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
  verifiedRoles: [] as string[],
}))
vi.mock("../src/state/app", () => ({ useApp: () => state }))
const bridge = vi.hoisted(() => ({ open: vi.fn(), mount: vi.fn() }))
vi.mock("../src/registration/walletBridge", () => ({
  openWalletHandoff: bridge.open,
  mountWalletBridge: bridge.mount,
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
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

const render = async () => act(async () => root.render(<Granted />))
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
    expect(bridge.open).toHaveBeenCalledWith("alice", false)
  })

  it("quotes the earned deposit once the server says the tag is earned", async () => {
    state.user = { ...state.user, tagEarned: true }
    await render()
    expect(container.textContent).toContain(depositAmount("earned_tag"))
    expect(container.textContent).not.toContain(depositAmount("standard"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", true)
  })

  // The invite tallies are a display counter.
  it("does not re-derive the price from the invite tallies", async () => {
    state.user = { ...state.user, inviteCountGeneral: FRIENDS_FOR_FREE_TAG }
    await render()
    expect(container.textContent).toContain(depositAmount("standard"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", false)
  })

  it("does not re-derive the price from a verified past zk.money role", async () => {
    state.verifiedRoles = ["past-zk-user"]
    await render()
    expect(container.textContent).toContain(depositAmount("standard"))
    await launch()
    expect(bridge.open).toHaveBeenCalledWith("alice", false)
  })
})
