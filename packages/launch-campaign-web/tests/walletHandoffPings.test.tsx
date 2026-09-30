// @vitest-environment jsdom
//
// Every way the campaign sends someone to the wallet reports one campaign_wallet_handoff: the
// claim CTAs as new-account clicks with their route, the Sign in links as existing-account clicks.
// The name sheet's Sign in links are in register.test.tsx; the automatic departure of a registered
// tag is in queueRegistryGate.test.tsx. The real hand-off runs and the navigation is recorded, so
// the test does not depend on which module carries the key material.
import { act, type ReactElement } from "react"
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
  friendsReserved: 0,
  tagEarned: false,
  justJoined: false,
  openFlow: () => {},
  toggleDevWindow: () => {},
  signOut: async () => void log.push(["sign-out"]),
}))
vi.mock("../src/state/app", () => ({ useApp: () => state }))
vi.mock("../src/invites", async (orig) => ({
  ...(await orig<object>()),
  prefetchInviteLinks: vi.fn(async () => null),
  arrivedViaInvite: () => false,
  useInviteUrl: () => ({ url: "https://campaign.test/i/abc", ready: true }),
}))
vi.mock("../src/share", () => ({ openXCompose: vi.fn() }))
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))

/** One log of what the page did, in order: pings and departures. */
const log = vi.hoisted(() => [] as unknown[][])
vi.mock("../src/lib/metrics", () => ({
  ping: (...args: unknown[]) => log.push(["ping", ...args]),
  pingOncePerVisit: () => {},
}))

const { Waitlist } = await import("../src/screens/Waitlist")
const { Verified } = await import("../src/screens/Verified")
const { TagClaimed } = await import("../src/screens/TagClaimed")
const { Granted } = await import("../src/screens/Granted")
const { Landing } = await import("../src/screens/Landing")

let container: HTMLDivElement
let root: Root
const realLocation = window.location
beforeEach(() => {
  // jsdom implements no navigation, so the departure is recorded: its path, the fee hint and the
  // tag a sign-in names.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...realLocation,
      assign: (href: string) => {
        const url = new URL(href)
        log.push([
          "navigate",
          url.pathname,
          url.searchParams.get("fee"),
          url.searchParams.get("handle"),
        ])
      },
    },
  })
  state.verifiedRoles = []
  state.friendsReserved = 0
  state.tagEarned = false
  log.length = 0
  localStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(window, "location", { configurable: true, value: realLocation })
})

const render = (screen: ReactElement) => act(async () => root.render(screen))
const click = (selector: string) =>
  act(async () => container.querySelector<HTMLElement>(selector)!.click())

// No passkey was derived on this page load, so every claim departure is plain for want of material.
const claim = (screen: string, kind: string) => [
  "ping",
  "campaign_wallet_handoff",
  {
    trigger: "click",
    account: "new",
    screen,
    kind,
    transport: "plain",
    plain_reason: "no_material",
  },
]
const signIn = (screen: string) => [
  "ping",
  "campaign_wallet_handoff",
  { trigger: "click", account: "existing", screen, transport: "plain", plain_reason: "sign_in" },
]

describe("claim hand-offs report the screen and the route before leaving", () => {
  it("Buy your tag on Tag Reserved, standard route", async () => {
    await render(<Waitlist />)
    await click(".lcw-waitlist__instant")
    expect(log).toEqual([
      claim("tag_reserved", "standard"),
      ["navigate", "/claim/alice", null, null],
    ])
  })

  it("Buy your tag on Tag Reserved, earned route", async () => {
    state.tagEarned = true
    await render(<Waitlist />)
    await click(".lcw-waitlist__instant")
    expect(log).toEqual([
      claim("tag_reserved", "earned_tag"),
      ["navigate", "/claim/alice", "waived", null],
    ])
  })

  it("Open wallet on Tag Reserved once this browser's wallet holds the tag", async () => {
    document.cookie = "zkm_wallet=bob"
    await render(<Waitlist />)
    const cta = () => container.querySelector(".lcw-waitlist__instant")!.textContent
    expect(cta()).toBe("Buy your tag")

    act(() => root.unmount())
    root = createRoot(container)
    document.cookie = "zkm_wallet=Alice"
    await render(<Waitlist />)
    expect(cta()).toBe("Open wallet")
    expect(container.querySelector(".lcw-waitlist__buy-helper")).toBeNull()
    await click(".lcw-waitlist__instant")
    expect(log).toEqual([
      claim("tag_reserved", "standard"),
      ["navigate", "/claim/alice", null, null],
    ])
    document.cookie = "zkm_wallet=; Max-Age=0"
  })

  it("Open wallet on Verified", async () => {
    state.tagEarned = true
    await render(<Verified />)
    await click(".lcw-verified__open")
    expect(log).toEqual([
      claim("verified", "earned_tag"),
      ["navigate", "/claim/alice", "waived", null],
    ])
  })

  it("Open wallet on Tag Claimed", async () => {
    state.friendsReserved = FRIENDS_FOR_FREE_TAG
    state.tagEarned = true
    await render(<TagClaimed />)
    await click(".lcw-verified__open")
    expect(log).toEqual([
      claim("tag_claimed", "earned_tag"),
      ["navigate", "/claim/alice", "waived", null],
    ])
  })

  it("Launch app on Granted, with no legacy launch event", async () => {
    await render(<Granted />)
    await click(".lcw-granted__launch")
    expect(log).toEqual([claim("granted", "standard"), ["navigate", "/claim/alice", null, null]])
  })

  it("each click counts once", async () => {
    await render(<Waitlist />)
    await click(".lcw-waitlist__instant")
    await click(".lcw-waitlist__instant")
    expect(log.filter(([kind]) => kind === "ping")).toHaveLength(2)
  })
})

describe("sign-ins report an existing account, never a claim", () => {
  it("the landing header and the landing link", async () => {
    await render(<Landing />)
    await click(".lcw-header__signin")
    await click(".lcw-landing__signin")
    expect(log).toEqual([
      signIn("landing"),
      ["navigate", "/enter", null, null],
      signIn("landing"),
      ["navigate", "/enter", null, null],
    ])
  })

  it("the Verified header", async () => {
    await render(<Verified />)
    await click(".lcw-header__signin")
    // The signed-in user's tag rides along, so the wallet asks for nothing.
    expect(log).toEqual([signIn("verified"), ["navigate", "/enter", null, "alice"]])
  })

  it("no header on Tag Reserved or Tag Claimed offers a sign-in", async () => {
    await render(<Waitlist />)
    expect(container.querySelector(".lcw-header__signin")).toBeNull()
    await render(<TagClaimed />)
    expect(container.querySelector(".lcw-header__signin")).toBeNull()
  })
})

describe("Pick a different tag reports a restart, never a departure", () => {
  it.each([
    ["Tag Reserved", () => <Waitlist />, "tag_reserved"],
    ["Granted", () => <Granted />, "granted"],
    ["Tag Claimed", () => <TagClaimed />, "tag_claimed"],
  ])("%s", async (_, screen, name) => {
    state.friendsReserved = name === "tag_claimed" ? FRIENDS_FOR_FREE_TAG : 0
    await render(screen())
    await click(".lcw-switch-tag")
    expect(log).toEqual([["ping", "campaign_tag_switch_clicked", { screen: name }], ["sign-out"]])
  })

  it("Verified offers no switch", async () => {
    await render(<Verified />)
    expect(container.querySelector(".lcw-switch-tag")).toBeNull()
  })
})
