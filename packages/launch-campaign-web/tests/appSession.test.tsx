// @vitest-environment jsdom
// AppProvider adopts the account each sign-in names: what one account verified, polled or cached
// must not carry over to the next one on the same browser, and an answer fetched for the earlier
// account is dropped when it lands late.
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WaitlistUser } from "../src/mocks"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  fetchSession: vi.fn(),
  fetchRoles: vi.fn(),
  signIn: vi.fn(),
  admission: { status: "queued" as "queued" | "granted", queuePosition: 42 },
  admissionReads: 0,
  inviteReads: 0,
}))

vi.mock("../src/auth", () => ({ fetchSessionUser: h.fetchSession }))
vi.mock("../src/eligibility", () => ({ fetchClaimedRoles: h.fetchRoles }))
vi.mock("../src/registration/campaignAccount", () => ({
  selectCampaignIdentity: vi.fn(async () => ({ address: "0xabc" })),
  signInCurrentIdentity: h.signIn,
}))
vi.mock("@obsidion/passkey-web", async (orig) => ({
  ...(await orig<object>()),
  currentDevicePosture: () => "phone",
  currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.4" }),
}))

const { AppProvider, useApp } = await import("../src/state/app")
const { SignInFlow } = await import("../src/flows/SignInFlow")
const { prefetchInviteLinks } = await import("../src/invites")
const { resetAllPersistence, setJoined, setLastUserHandle, setVerifiedRoles } = await import(
  "../src/mocks"
)

const user = (handle: string): WaitlistUser => ({
  handle,
  tag: `${handle}.zk.money`,
  avatarUrl: "",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
})
const alice = user("alice")
const bob = user("bob")

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
let state: ReturnType<typeof useApp>

function Screen() {
  state = useApp()
  const [signingIn, setSigningIn] = useState(false)
  return (
    <>
      <button onClick={() => setSigningIn(true)}>Sign in as another account</button>
      {signingIn && <SignInFlow onClose={() => setSigningIn(false)} />}
    </>
  )
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)))

const render = async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <Screen />
        </AppProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}

const signInAgain = async () => {
  await act(async () => container.querySelector("button")!.click())
  await settle()
}

beforeEach(() => {
  resetAllPersistence()
  h.admission = { status: "queued", queuePosition: 42 }
  h.admissionReads = 0
  h.inviteReads = 0
  h.fetchSession.mockReset()
  h.fetchRoles.mockReset().mockResolvedValue([])
  h.signIn.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/api/admission")) {
        h.admissionReads++
        const { status, queuePosition } = h.admission
        return {
          ok: true,
          json: async () =>
            status === "granted"
              ? { status, queuePosition: null, friendsReserved: 0 }
              : { status, queuePosition, friendsReserved: 0 },
        }
      }
      if (String(url).includes("/api/invites/mine")) {
        h.inviteReads++
        return {
          ok: true,
          json: async () => ({
            links: [
              {
                sourceType: "general-invite",
                url: `https://invite.zk.money/code-${h.inviteReads}`,
                ogImageUrl: null,
              },
            ],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  queryClient.clear()
  container.remove()
  vi.unstubAllGlobals()
})

/** A browser where Alice signed in earlier and verified as a past zk.money user. */
const aliceVerifiedSession = () => {
  setJoined(true)
  setLastUserHandle("alice")
  setVerifiedRoles(["past-zk-user"])
  h.fetchSession.mockResolvedValue(alice)
  h.fetchRoles.mockResolvedValue(["past-zk-user"])
}

describe("signing into another account", () => {
  it("drops the verified role, polls admission and fetches links for the new account", async () => {
    aliceVerifiedSession()
    await render()
    expect(state.user?.handle).toBe("alice")
    expect(state.verifiedRoles).toEqual(["past-zk-user"])
    expect(state.admissionStatus).toBe("queued")
    const aliceLinks = await prefetchInviteLinks()
    expect(aliceLinks?.[0]?.url).toBe("https://invite.zk.money/code-1")
    const readsBefore = { admission: h.admissionReads, roles: h.fetchRoles.mock.calls.length }

    h.fetchSession.mockResolvedValue(bob)
    h.fetchRoles.mockResolvedValue([])
    h.admission = { status: "queued", queuePosition: 7 }
    await signInAgain()

    expect(state.user?.handle).toBe("bob")
    expect(state.verifiedRoles).toEqual([])
    expect(h.fetchRoles.mock.calls.length).toBe(readsBefore.roles + 1)
    expect(h.admissionReads).toBe(readsBefore.admission + 1)
    expect(state.queuePosition).toBe(7)
    // Bob's links, not the ones cached for Alice.
    expect((await prefetchInviteLinks())?.[0]?.url).toBe("https://invite.zk.money/code-2")
  })

  it("does not inherit the previous account's granted admission", async () => {
    aliceVerifiedSession()
    h.admission = { status: "granted", queuePosition: 0 }
    await render()
    expect(state.admissionStatus).toBe("granted")

    h.fetchSession.mockResolvedValue(bob)
    h.admission = { status: "queued", queuePosition: 9 }
    await signInAgain()
    expect(state.user?.handle).toBe("bob")
    expect(state.admissionStatus).toBe("queued")
    expect(state.queuePosition).toBe(9)
  })

  it("keeps the roles the server reports for an account signing in fresh", async () => {
    // No session on this browser yet; the server knows Alice is a past user.
    h.fetchSession.mockResolvedValueOnce(null).mockResolvedValue(alice)
    h.fetchRoles.mockResolvedValue(["past-zk-user"])
    await render()
    expect(state.user).toBeNull()

    await signInAgain()
    expect(state.user?.handle).toBe("alice")
    expect(state.verifiedRoles).toEqual(["past-zk-user"])
    expect(state.screen).toBe("queue")
  })

  it("drops a roles answer for the earlier account that lands after the switch", async () => {
    aliceVerifiedSession()
    let answerAlice!: (roles: string[]) => void
    h.fetchRoles.mockImplementationOnce(() => new Promise((resolve) => (answerAlice = resolve)))
    await render()
    expect(state.user?.handle).toBe("alice")

    h.fetchSession.mockResolvedValue(bob)
    h.fetchRoles.mockResolvedValue([])
    await signInAgain()
    expect(state.user?.handle).toBe("bob")
    expect(state.verifiedRoles).toEqual([])

    await act(async () => {
      answerAlice(["past-zk-user"])
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(state.verifiedRoles).toEqual([])
  })

  it("signing the same account in again keeps its state and its cached links", async () => {
    aliceVerifiedSession()
    await render()
    await prefetchInviteLinks()
    const readsBefore = h.admissionReads

    await signInAgain()
    expect(state.user?.handle).toBe("alice")
    expect(state.verifiedRoles).toEqual(["past-zk-user"])
    expect(h.admissionReads).toBe(readsBefore)
    expect((await prefetchInviteLinks())?.[0]?.url).toBe("https://invite.zk.money/code-1")
  })
})
