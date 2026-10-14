// @vitest-environment jsdom
//
// The completion screens price and hand off from the derived earned flag, so a signal the session
// has not caught up with still opens the wallet on the earned route.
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
// The invite link is warmed over the network; only its presence matters here.
vi.mock("../src/invites", async (orig) => ({
  ...(await orig<object>()),
  prefetchInviteLinks: vi.fn(async () => null),
  useInviteUrl: () => ({ url: "https://campaign.test/i/abc", ready: true }),
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/share", () => ({ openXCompose: vi.fn() }))

const { TagClaimed } = await import("../src/screens/TagClaimed")
const { Verified } = await import("../src/screens/Verified")
const { depositDollars } = await import("../src/registration/registrationFee")

let container: HTMLDivElement
let root: Root
let opened: string[]
const realLocation = window.location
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
  opened = []
  // The hand-off leaves in this tab; jsdom implements no navigation, so the assign is recorded.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, assign: (url: string) => void opened.push(url) },
  })
  localStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(window, "location", { configurable: true, value: realLocation })
  vi.unstubAllGlobals()
})

// The provider derives the flag the screens read; these cases set the signals and let the real
// helper decide.
const render = async (screen: React.ReactElement) => {
  state.tagEarned = deriveTagEarned(
    state.user.tagEarned,
    state.verifiedRoles,
    state.friendsReserved,
  )
  await act(async () => root.render(screen))
}

const openWallet = () =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(".lcw-verified__open")!.click()
  })

const feeParam = () => new URL(opened[0]).searchParams.get("fee")

describe("earned hand-off", () => {
  it("TagClaimed quotes the earned deposit and waives the fee on the polled count alone", async () => {
    state.friendsReserved = FRIENDS_FOR_FREE_TAG
    await render(<TagClaimed />)

    // Both routes ask the same deposit; the waiver still rides the hand-off.
    expect(container.textContent).toContain(depositDollars("earned_tag"))
    await openWallet()
    expect(feeParam()).toBe("waived")
  })

  it("Verified waives the fee on a recorded past-user claim alone", async () => {
    state.verifiedRoles = ["past-zk-user"]
    await render(<Verified />)

    await openWallet()
    expect(feeParam()).toBe("waived")
  })

  it("Verified keeps the paid route when no signal says earned", async () => {
    await render(<Verified />)

    await openWallet()
    expect(feeParam()).toBeNull()
  })
})
