// @vitest-environment jsdom
//
// `tagEarned` and the invite tallies move server-side (a claim awarded here, a friend signing up
// elsewhere), so the app state re-reads the session instead of trusting the boot snapshot.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import type { WaitlistUser } from "../src/mocks"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ADDRESS = "0x1234567890123456789012345678901234567890"

const session = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock("../src/auth", () => ({ fetchSessionUser: session.fetch }))

const eligibility = vi.hoisted(() => ({
  submitClaim: vi.fn(),
  lookupEligibleRoles: vi.fn(),
  isNullifierClaimed: vi.fn(),
  ensureFreshChecker: vi.fn(),
}))
vi.mock("../src/eligibility", async (actual) => ({
  ROLE_CATEGORY: { "past-zk-user": 1 },
  ClaimRateLimitedError: (await actual<typeof import("../src/eligibility")>())
    .ClaimRateLimitedError,
  devLatency: vi.fn(),
  devSignOutcome: () => null,
  ensureFreshChecker: eligibility.ensureFreshChecker,
  fetchClaimedRoles: vi.fn(async () => []),
  isAddressKnownClaimed: () => false,
  isNullifierClaimed: eligibility.isNullifierClaimed,
  lookupEligibleRoles: eligibility.lookupEligibleRoles,
  prefetchEligibilityTree: vi.fn(),
  rememberClaimedAddress: vi.fn(),
  SignedOutError: (await actual<typeof import("../src/eligibility")>()).SignedOutError,
  submitClaim: eligibility.submitClaim,
}))
// The proving pipeline is the part that cannot run in jsdom (bb.js + a worker); the claim's
// outcome is all this test needs from it.
const prover = vi.hoisted(() => ({
  generateProof: vi.fn(),
  ProofNetworkError: class extends Error {},
}))
vi.mock("../lib/eligibility/prover", () => prover)
vi.mock("../lib/eligibility/prover/inputs", () => ({
  recoverSignerAddress: vi.fn(async () => ADDRESS),
}))
vi.mock("../lib/eligibility/prover/nullifier", () => ({ eligibilityNullifier: () => "0xnull" }))
// A connected wallet: "Sign to verify" then signs straight away instead of opening AppKit.
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: ADDRESS, isConnected: true }),
  useSignMessage: () => ({ signMessageAsync: vi.fn(async () => "0xsig") }),
}))
vi.mock("../src/wallet/appkit", () => ({ useAppKit: () => ({ open: vi.fn() }) }))
vi.mock("../src/invites", () => ({
  prefetchInviteLinks: vi.fn(async () => null),
  resetInviteLinks: vi.fn(),
}))
// Re-rendering the tree stands in for a poll answering with a new count.
const poll = vi.hoisted(() => ({ friendsReserved: null as number | null }))
vi.mock("../src/state/useAdmission", () => ({
  useAdmission: () => ({
    admissionStatus: "queued",
    queuePosition: null,
    friendsReserved: poll.friendsReserved,
    settled: true,
    setAdmissionStatus: vi.fn(),
  }),
  useInvalidateAdmission: () => vi.fn(),
}))
vi.mock("../src/lib/metrics", () => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/registration/walletHandoff", () => ({
  openWalletHandoff: vi.fn(),
  prepareWalletHandoff: vi.fn(),
}))
// Canvas confetti has no 2d context in jsdom.
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))

const { AppProvider } = await import("../src/state/app")
const { ClaimRateLimitedError, SignedOutError } = await import("../src/eligibility")
const { VerifyFlow } = await import("../src/flows/VerifyFlow")
const { Waitlist } = await import("../src/screens/Waitlist")
const { isJoined, setJoined } = await import("../src/mocks")
const { depositDollars } = await import("../src/registration/registrationFee")

// The Buy CTA's helper line is where the screen names a figure.
const STANDARD = depositDollars("standard")!
const EARNED = depositDollars("earned_tag")!

const user = (tagEarned: boolean): WaitlistUser => ({
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "https://campaign.test/avatar.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned,
})

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
beforeEach(() => {
  localStorage.clear()
  setJoined(true)
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  poll.friendsReserved = null
  session.fetch.mockReset().mockResolvedValue(user(false))
  eligibility.submitClaim.mockReset().mockResolvedValue({ awarded: true })
  prover.generateProof.mockReset().mockResolvedValue({ proof: "0x" })
  eligibility.lookupEligibleRoles.mockReset().mockResolvedValue(["past-zk-user"])
  eligibility.isNullifierClaimed.mockReset().mockResolvedValue(false)
  eligibility.ensureFreshChecker.mockReset().mockResolvedValue({ categoriesFor: () => [1] })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  queryClient.clear()
  container.remove()
})

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** Past the address lookup's 350ms debounce. */
const settleLookup = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })

async function render(withVerify = false) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <Waitlist />
          {withVerify && <VerifyFlow />}
        </AppProvider>
      </QueryClientProvider>,
    ),
  )
  await flush()
}

const quotedDeposit = () => {
  const text = container.querySelector(".lcw-waitlist__buy-helper")!.textContent ?? ""
  if (text.includes(STANDARD)) return "standard"
  if (text.includes(EARNED)) return "earned"
  return text
}

function typeAddress(value: string) {
  const input = container.querySelector<HTMLInputElement>(".lcw-field__raw")!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("refreshUser", () => {
  it("re-reads the session after a claim is awarded, so an earned tag reprices the deposit", async () => {
    session.fetch.mockResolvedValueOnce(user(false)).mockResolvedValue(user(true))
    await render(true)
    expect(quotedDeposit()).toBe("standard")

    typeAddress(ADDRESS)
    await settleLookup()
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".lcw-verify__sign button")!.click()
    })
    await flush()

    expect(eligibility.submitClaim).toHaveBeenCalledTimes(1)
    expect(session.fetch).toHaveBeenCalledTimes(2)
    expect(quotedDeposit()).toBe("earned")
  })

  it("re-reads the session when the tab becomes visible again", async () => {
    await render()
    expect(quotedDeposit()).toBe("standard")

    session.fetch.mockResolvedValue(user(true))
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await flush()

    expect(session.fetch).toHaveBeenCalledTimes(2)
    expect(quotedDeposit()).toBe("earned")
  })

  it("ignores an older refresh that answers after a newer one", async () => {
    await render()
    expect(quotedDeposit()).toBe("standard")

    // The first refresh read the session before the award landed and answers last.
    let answerStale: (value: ReturnType<typeof user>) => void = () => {}
    session.fetch
      .mockImplementationOnce(() => new Promise((resolve) => (answerStale = resolve)))
      .mockResolvedValueOnce(user(true))
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await flush()
    expect(quotedDeposit()).toBe("earned")

    await act(async () => {
      answerStale(user(false))
    })
    await flush()

    expect(session.fetch).toHaveBeenCalledTimes(3)
    expect(quotedDeposit()).toBe("earned")
  })

  it("keeps the signed-in user when the refresh fails", async () => {
    await render()

    session.fetch.mockRejectedValueOnce(new Error("offline"))
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await flush()

    expect(session.fetch).toHaveBeenCalledTimes(3)
    expect(container.querySelector(".lcw-tagcard__pill b")!.textContent).toBe("@alice")
    expect(quotedDeposit()).toBe("standard")
  })

  it("goes to the landing page when the session ended in another tab", async () => {
    await render()

    const fetch = vi.spyOn(globalThis, "fetch")
    session.fetch.mockResolvedValueOnce(null)
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    await flush()

    expect(container.querySelector(".lcw-tagcard__pill")).toBeNull()
    expect(isJoined()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()
  })

  it("asks the person to sign in again when the claim finds no session", async () => {
    eligibility.submitClaim.mockRejectedValue(new SignedOutError())
    await render(true)
    typeAddress(ADDRESS)
    await settleLookup()
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".lcw-verify__sign button")!.click(),
    )
    await flush()

    expect(container.querySelector(".lcw-result p")!.textContent).toMatch(/^Your session ended/)
    const signIn = [...container.querySelectorAll<HTMLButtonElement>(".lcw-result button")].find(
      (button) => button.textContent === "Sign in again",
    )!
    await act(async () => signIn.click())
    await flush()

    expect(container.querySelector(".lcw-tagcard__pill")).toBeNull()
  })

  it("reprices on the poll and re-reads the session once the friends count is enough", async () => {
    session.fetch.mockResolvedValueOnce(user(false)).mockResolvedValue(user(true))
    await render()
    expect(session.fetch).toHaveBeenCalledTimes(1)
    expect(quotedDeposit()).toBe("standard")

    poll.friendsReserved = FRIENDS_FOR_FREE_TAG
    await render()

    expect(session.fetch).toHaveBeenCalledTimes(2)
    expect(quotedDeposit()).toBe("earned")
  })

  it("asks once per count when the session has not caught up yet", async () => {
    session.fetch.mockResolvedValueOnce(user(false)).mockRejectedValue(new Error("offline"))
    poll.friendsReserved = FRIENDS_FOR_FREE_TAG
    await render()
    expect(session.fetch).toHaveBeenCalledTimes(2)

    await render()
    await render()

    expect(session.fetch).toHaveBeenCalledTimes(2)
    // The count alone earns the tag, so the price does not wait on the session catching up.
    expect(quotedDeposit()).toBe("earned")
  })

  it("keeps the signed-in user when the session answers for a different handle", async () => {
    await render()

    session.fetch.mockResolvedValue({ ...user(true), handle: "bob", tag: "bob.zk.money" })
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await flush()

    expect(session.fetch).toHaveBeenCalledTimes(2)
    expect(container.querySelector(".lcw-tagcard__pill b")!.textContent).toBe("@alice")
    expect(quotedDeposit()).toBe("standard")
  })
})

describe("a claim over the rate limit", () => {
  it.each([
    [2561, "Too many claim attempts. Try again in 43 minutes."],
    [60, "Too many claim attempts. Try again in 1 minute."],
    [null, "Too many claim attempts. Try again later."],
  ])("tells the person when to try again: %s s", async (retryAfterSec, message) => {
    eligibility.submitClaim.mockRejectedValue(new ClaimRateLimitedError(retryAfterSec))
    await render(true)
    typeAddress(ADDRESS)
    await settleLookup()
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".lcw-verify__sign button")!.click(),
    )
    await flush()
    expect(container.querySelector(".lcw-result p")!.textContent).toBe(message)
  })
})

describe("a claim that loses the network", () => {
  it.each([
    ["a proof download", prover.generateProof, new prover.ProofNetworkError("Failed to fetch")],
    ["the claim request", eligibility.submitClaim, new TypeError("Failed to fetch")],
  ])("tells the person to check their connection when %s fails", async (_, step, error) => {
    step.mockRejectedValue(error)
    await render(true)
    typeAddress(ADDRESS)
    await settleLookup()
    const sign = container.querySelector<HTMLButtonElement>(".lcw-verify__sign button")!
    await act(async () => sign.click())
    await flush()
    const message = container.querySelector(".lcw-result p")!.textContent
    expect(message).toMatch(/^We couldn't reach the network/)
  })
})
