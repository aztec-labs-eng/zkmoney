// @vitest-environment jsdom
//
// `tagEarned` and the invite tallies move server-side (a claim awarded here, a friend signing up
// elsewhere), so the app state re-reads the session instead of trusting the boot snapshot.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
vi.mock("../src/eligibility", () => ({
  ROLE_CATEGORY: { "past-zk-user": 1, "aztec-sale": 2 },
  clearHandoffAddress: vi.fn(),
  devLatency: vi.fn(),
  devSignOutcome: () => null,
  ensureFreshChecker: eligibility.ensureFreshChecker,
  fetchClaimedRoles: vi.fn(async () => []),
  isNullifierClaimed: eligibility.isNullifierClaimed,
  lookupEligibleRoles: eligibility.lookupEligibleRoles,
  peekHandoffAddress: () => null,
  setHandoffAddress: vi.fn(),
  submitClaim: eligibility.submitClaim,
}))
// The proving pipeline is the part that cannot run in jsdom (bb.js + a worker); the claim's
// outcome is all this test needs from it.
vi.mock("../lib/eligibility/prover", () => ({
  generateProof: vi.fn(async () => ({ proof: "0x" })),
}))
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
vi.mock("../src/invites", () => ({ prefetchInviteLinks: vi.fn(async () => null) }))
vi.mock("../src/state/useAdmission", () => ({
  useAdmission: () => ({
    admissionStatus: "queued",
    queuePosition: null,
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
// Canvas confetti has no 2d context in jsdom.
vi.mock("../src/components/ConfettiBurst", () => ({ ConfettiBurst: () => null }))

const { AppProvider } = await import("../src/state/app")
const { VerifyFlow } = await import("../src/flows/VerifyFlow")
const { Waitlist } = await import("../src/screens/Waitlist")
const { setJoined } = await import("../src/mocks")
const { depositAmount } = await import("../src/registration/registrationFee")

const STANDARD = depositAmount("standard")!
const EARNED = depositAmount("earned_tag")!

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
beforeEach(() => {
  localStorage.clear()
  setJoined(true)
  session.fetch.mockReset().mockResolvedValue(user(false))
  eligibility.submitClaim.mockReset().mockResolvedValue({ awarded: true })
  eligibility.lookupEligibleRoles.mockReset().mockResolvedValue(["past-zk-user"])
  eligibility.isNullifierClaimed.mockReset().mockResolvedValue(false)
  eligibility.ensureFreshChecker.mockReset().mockResolvedValue({ categoriesFor: () => [1] })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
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
      <AppProvider>
        <Waitlist />
        {withVerify && <VerifyFlow flavor="zk" />}
      </AppProvider>,
    ),
  )
  await flush()
}

const quotedDeposit = () => {
  const text = container.querySelector(".lcw-waitlist__instant")!.textContent ?? ""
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

  it("keeps the signed-in user when the refresh fails or the session answers nothing", async () => {
    await render()

    session.fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(null)
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await flush()

    expect(session.fetch).toHaveBeenCalledTimes(3)
    expect(container.querySelector(".lcw-waitlist__tag-handle")!.textContent).toBe("@alice")
    expect(quotedDeposit()).toBe("standard")
  })
})
