// @vitest-environment jsdom
//
// The Tag Claimed confetti is the Figma frame's bottom layer: the glow, the header and the content
// all paint over it, so no piece lands on the copy.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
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
    tagEarned: true,
  },
  verifiedRoles: [] as RoleId[],
  friendsReserved: 0,
  tagEarned: true,
}))
vi.mock("../src/state/app", () => ({ useApp: () => state }))
vi.mock("../src/invites", async (orig) => ({
  ...(await orig<object>()),
  prefetchInviteLinks: vi.fn(async () => null),
  useInviteUrl: () => ({ url: "https://campaign.test/i/abc", ready: true }),
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/registration/walletHandoff", () => ({
  openWalletHandoff: vi.fn(),
  prepareWalletHandoff: vi.fn(async () => undefined),
}))

const { TagClaimed } = await import("../src/screens/TagClaimed")

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  state.friendsReserved = FRIENDS_FOR_FREE_TAG
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("Tag Claimed confetti", () => {
  it("is the screen's first layer, under the glow, the header and the content", async () => {
    await act(async () => root.render(<TagClaimed />))
    const screen = container.querySelector(".lcw-screen")!
    const layers = Array.from(screen.children).map((el) => el.className)
    expect(layers[0]).toBe("lcw-confetti-static")
    expect(layers.indexOf("lcw-bg lcw-bg--dim")).toBeGreaterThan(0)
    expect(layers.indexOf("lcw-header")).toBeGreaterThan(0)
    expect(layers.indexOf("lcw-verified__content")).toBeGreaterThan(0)
  })
})
