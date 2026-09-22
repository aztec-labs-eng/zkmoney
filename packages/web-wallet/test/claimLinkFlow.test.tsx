import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { PAYLINK_NOT_CLAIMABLE_YET_MESSAGE } from "../src/features/paylink/claimWindow"

vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
  GradientSpinner: () => <i data-icon="spinner" />,
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
}))

const isWindowRevert = vi.fn((_e: unknown) => false)
vi.mock("@obsidion/front-core", () => ({
  isPaylinkWindowRevert: (e: unknown) => isWindowRevert(e),
  useAztecContext: () => aztec,
  useContractServiceContext: () => contracts,
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
}))

// Status deps: set by the tests that need the note read; empty means viewLink never runs.
const aztec: { obsidionWallet?: unknown } = {}
const contracts: { contractService?: unknown } = {}
type Stage = (s: string) => void
const decodeLink = vi.fn()
const viewLink = vi.fn()
const claimSponsoredLink = vi.fn(
  async (_deps: unknown, _fragment: string, _setStage: Stage, _proof?: unknown) => "0xclaimtx",
)
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  decodeLink: (f: string) => decodeLink(f),
  viewLink: (...a: unknown[]) => viewLink(...a),
  claimSponsoredLink: (...a: Parameters<typeof claimSponsoredLink>) => claimSponsoredLink(...a),
}))
const obtainEmailClaimProof = vi.fn(
  async (_account: unknown, _params: unknown, _s: Stage) => "proof",
)
// The withdraw-to-Ethereum modal pulls in the notifications panel and web storage; out of scope here.
vi.mock("../src/features/paylink/ClaimToL1Modal", () => ({ ClaimToL1Modal: () => null }))

vi.mock("../src/features/paylink/emailClaim", () => ({
  obtainEmailClaimProof: (...a: Parameters<typeof obtainEmailClaimProof>) =>
    obtainEmailClaimProof(...a),
}))
const chainNowRef: { now: number | undefined } = { now: undefined }
vi.mock("../src/features/paylink/chainTime", () => ({
  usePolledChainSeconds: () => chainNowRef.now,
}))
let paylinkDeps: unknown
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => paylinkDeps,
}))
const clearClaimStash = vi.fn()
vi.mock("../src/features/paylink/claimStash", () => ({
  clearClaimStash: (fragment?: string) => clearClaimStash(fragment),
}))
vi.mock("@obsidion/sdk", () => ({
  EmailMismatchError: class EmailMismatchError extends Error {
    constructor(opts?: { lockedTo?: string }) {
      super(`This link is locked to ${opts?.lockedTo}. Sign in with that account and try again.`)
    }
  },
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", nodeUrl: "http://node" }),
}))
vi.mock("../src/lib/explorer", () => ({
  l2TxUrl: (_n: string, _u: string, hash: string) => `https://explorer/${hash}`,
}))
const showErrorModal = vi.fn()
const showReportableError = vi.fn()
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: (...a: unknown[]) => showErrorModal(...a),
  showReportableError: (...a: unknown[]) => showReportableError(...a),
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
const openPanel = vi.fn()
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: () => openPanel() }))
const progress = { stage: vi.fn(), done: vi.fn(), fail: vi.fn(), cancel: vi.fn() }
const trackClaimProgress = vi.fn((_summary: string) => progress)
vi.mock("../src/features/notifications/txProgress", () => ({
  trackClaimProgress: (summary: string) => trackClaimProgress(summary),
}))

const { useClaimLinkFlow, resetRunningClaimsForTests } = await import(
  "../src/features/paylink/useClaimLinkFlow"
)
const { EmailMismatchError } = await import("@obsidion/sdk")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const directLink = {
  url: "https://wallet/link#frag",
  fragment: "frag",
  amount: "100",
  status: "unclaimed",
  flavor: "direct",
  txHash: "0x0093c3aabbccddee",
}
const emailLink = { ...directLink, flavor: "email", email: "satoshi@gmail.com", commitment: "0x2a" }
const emailLock = {
  paylinkType: DEFAULT_CONTRACTS.paylinkEmail,
  email: "satoshi@gmail.com",
  commitment: "0x2a",
}

function Harness({ fragment, onDone }: { fragment: string | null; onDone: () => void }) {
  return <div>{useClaimLinkFlow(fragment, onDone).modal}</div>
}

describe("useClaimLinkFlow", () => {
  let container: HTMLDivElement
  let root: Root
  const onDone = vi.fn()

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    decodeLink.mockReturnValue(directLink)
    delete aztec.obsidionWallet
    delete contracts.contractService
    claimSponsoredLink.mockImplementation(async () => "0xclaimtx")
    paylinkDeps = undefined
    chainNowRef.now = undefined
    isWindowRevert.mockReturnValue(false)
    resetRunningClaimsForTests()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  const button = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)

  async function render(fragment: string | null = "frag") {
    await act(async () => {
      root.render(<Harness fragment={fragment} onDone={onDone} />)
    })
  }

  it("renders the direct flavor with Decline / Accept and the funding tx", async () => {
    await render()
    expect(container.textContent).toContain("Unclaimed")
    expect(container.textContent).toContain("$100")
    expect(container.textContent).toContain("Claim your payment")
    expect(container.textContent).toContain("Accept to receive money in your account")
    expect(button("Decline")).toBeDefined()
    expect(button("Accept")).toBeDefined()
    expect(container.textContent).toContain("Today, 14:32")
    const link = container.querySelector<HTMLAnchorElement>("a.ww-request-detail__hash")
    expect(link?.href).toBe("https://explorer/0x0093c3aabbccddee")
  })

  // The fragment's amount is unsigned text; only the escrow note's figure is ever shown.
  it("shows no amount until the escrow note is read", async () => {
    decodeLink.mockReturnValue({ ...directLink, amount: undefined })
    let resolveView: (v: unknown) => void = () => {}
    viewLink.mockReturnValue(new Promise((r) => (resolveView = r)))
    aztec.obsidionWallet = {}
    contracts.contractService = {}
    await render()
    expect(container.textContent).not.toContain("$")
    expect(button("Accept")).toBeDefined()
    await act(async () => resolveView({ ...directLink, amount: "5" }))
    expect(container.textContent).toContain("$5")
  })

  it("shows a countdown instead of Accept while the grace window is open", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    chainNowRef.now = 1_800_000_000
    decodeLink.mockReturnValue({ ...directLink, claimableFrom: 1_800_000_100 })
    await render()
    expect(container.textContent).toContain("Claim available in 1:40")
    expect(button("Accept")).toBeUndefined()
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("offers Accept once chain time reaches from_claimable", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    chainNowRef.now = 1_800_000_100
    decodeLink.mockReturnValue({ ...directLink, claimableFrom: 1_800_000_100 })
    await render()
    expect(button("Accept")).toBeDefined()
    expect(container.textContent).not.toContain("Claim available in")
  })

  it("Decline clears the stash and hands control back without claiming", async () => {
    await render()
    await act(async () => button("Decline")?.click())
    expect(onDone).toHaveBeenCalledOnce()
    expect(clearClaimStash).toHaveBeenCalledOnce()
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("renders the email flavor with Google and a stubbed Apple claim", async () => {
    decodeLink.mockReturnValue({ ...directLink, flavor: "email", email: "satoshi@gmail.com" })
    await render()
    expect(container.textContent).toContain(
      "Confirm satoshi@gmail.com to securely receive funds in your account",
    )
    expect(container.textContent).toContain("or")
    expect(button("Claim with Google")).toBeDefined()
    await act(async () => button("Claim with Apple")?.click())
    expect(showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Not available yet" }),
    )
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("hands off to the notification bar when the passkey ceremony ends", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: (hash: string) => void
    claimSponsoredLink.mockImplementation(
      async (_deps: unknown, _fragment: string, advance: Stage) => {
        advance("building")
        advance("proving")
        return new Promise<string>((r) => {
          resolveClaim = r
        })
      },
    )

    await render()
    await act(async () => button("Accept")?.click())
    // The sheet holds the user through the beats that need them (never the proof); the row
    // mirrors each stage.
    expect(container.textContent).toContain("Preparing transaction...")
    expect(container.textContent).not.toContain("Proving")
    expect(container.textContent).toContain("Don't close this screen")
    expect(container.textContent).not.toContain("Claim your payment")
    expect(trackClaimProgress).toHaveBeenCalledWith("$100 via paylink")
    expect(progress.stage.mock.calls.map(([s]) => s)).toEqual(["building", "proving"])
    expect(onDone).not.toHaveBeenCalled()

    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey")
    await act(async () => provingProgress.emitSigningEnd())
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()

    // The proof finishes with no UI attached; the row settles on the tx.
    await act(async () => root.render(<Harness fragment={null} onDone={onDone} />))
    await act(async () => resolveClaim("0xclaimtx"))
    expect(progress.done).toHaveBeenCalledWith("0xclaimtx")
    expect(clearClaimStash).toHaveBeenCalledOnce()
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it("a claim that never signs hands off when it lands", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    await render()
    await act(async () => button("Accept")?.click())
    await act(async () => new Promise((r) => setTimeout(r)))
    expect(progress.done).toHaveBeenCalledWith("0xclaimtx")
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
    expect(clearClaimStash).toHaveBeenCalledOnce()
  })

  it("a second Accept in the same batch does not start a second claim", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: (hash: string) => void
    claimSponsoredLink.mockImplementation(
      () =>
        new Promise<string>((r) => {
          resolveClaim = r
        }),
    )
    await render()
    await act(async () => {
      button("Accept")?.click()
      button("Accept")?.click()
    })
    expect(claimSponsoredLink).toHaveBeenCalledOnce()
    expect(trackClaimProgress).toHaveBeenCalledOnce()
    await act(async () => resolveClaim("0xclaimtx"))
    expect(progress.done).toHaveBeenCalledOnce()
  })

  it("a remount during an in-flight claim shows nothing instead of re-prompting", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: (hash: string) => void
    let advance!: Stage
    claimSponsoredLink.mockImplementation(
      (_deps: unknown, _fragment: string, onStage: Stage) =>
        new Promise<string>((r) => {
          advance = onStage
          resolveClaim = r
        }),
    )
    await render()
    await act(async () => button("Accept")?.click())
    await act(async () => advance("building"))
    expect(container.textContent).toContain("Preparing transaction...")

    // Leave Home and come back while the stash still holds the fragment.
    await act(async () => root.unmount())
    root = createRoot(container)
    onDone.mockClear()
    await render()
    expect(button("Accept")).toBeUndefined()
    expect(container.textContent).not.toContain("Claiming payment")
    expect(onDone).toHaveBeenCalledOnce()

    // The original call keeps feeding the row.
    await act(async () => advance("submitting"))
    await act(async () => resolveClaim("0xclaimtx"))
    expect(claimSponsoredLink).toHaveBeenCalledOnce()
    expect(progress.stage).toHaveBeenLastCalledWith("submitting")
    expect(progress.done).toHaveBeenCalledWith("0xclaimtx")
  })

  it("a claim that outlives its prompt clears only its own stash entry", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: (hash: string) => void
    claimSponsoredLink.mockImplementation(
      async (_deps: unknown, _fragment: unknown, setStage: unknown) => {
        const hash = await new Promise<string>((r) => {
          resolveClaim = r
        })
        ;(setStage as (s: string) => void)("submitting")
        return hash
      },
    )
    await render("fragA")
    await act(async () => button("Accept")?.click())
    expect(container.textContent).toContain("Preparing transaction...")

    // The user lands on another link while A is still proving.
    decodeLink.mockReturnValue({ ...directLink, fragment: "fragB", amount: "7" })
    await render("fragB")
    expect(container.textContent).toContain("$7")
    expect(container.textContent).toContain("Accept to receive money")

    await act(async () => resolveClaim("0xclaimtx"))
    expect(clearClaimStash).toHaveBeenCalledWith("fragA")
    expect(clearClaimStash).not.toHaveBeenCalledWith("fragB")
    // B's prompt is untouched by A settling.
    expect(container.textContent).not.toContain("Submitting to the network")
    expect(button("Accept")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("a claim that fails before the hand-off reopens the prompt behind the failure sheet", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    const failure = new Error("boom")
    claimSponsoredLink.mockRejectedValueOnce(failure)
    await render()
    await act(async () => button("Accept")?.click())
    expect(progress.fail).toHaveBeenCalledWith("boom")
    expect(showReportableError).toHaveBeenCalledWith(failure, "paylink:claim", {
      title: "Claim failed",
      message: "boom",
    })
    expect(showErrorModal).not.toHaveBeenCalled()
    expect(openPanel).not.toHaveBeenCalled()
    expect(button("Accept")).toBeDefined()
    expect(clearClaimStash).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("a cached email proof that fails at the claim stage explains itself, and the prompt retries", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    decodeLink.mockReturnValue(emailLink)
    // The proof comes from the cache: no Google or email-proving stage before the claim.
    const failure = new Error("Transaction simulation failed")
    claimSponsoredLink.mockImplementationOnce(async (_deps, _fragment, advance) => {
      advance("building")
      throw failure
    })
    await render()
    await act(async () => button("Claim with Google")?.click())
    expect(obtainEmailClaimProof).toHaveBeenCalledWith("0xme", emailLock, expect.any(Function))
    expect(claimSponsoredLink).toHaveBeenCalledWith(
      paylinkDeps,
      "frag",
      expect.any(Function),
      "proof",
    )
    expect(progress.stage.mock.calls.map(([s]) => s)).toEqual(["building"])
    expect(progress.fail).toHaveBeenCalledWith("Transaction simulation failed")
    expect(showReportableError).toHaveBeenCalledWith(failure, "paylink:claim", {
      title: "Claim failed",
      message: "Transaction simulation failed",
    })
    expect(showErrorModal).not.toHaveBeenCalled()
    expect(openPanel).not.toHaveBeenCalled()
    expect(button("Claim with Google")).toBeDefined()
    expect(clearClaimStash).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()

    // The same unclaimed link claims again on its cached proof, under a fresh row.
    await act(async () => button("Claim with Google")?.click())
    await act(async () => new Promise((r) => setTimeout(r)))
    expect(obtainEmailClaimProof).toHaveBeenCalledTimes(2)
    expect(claimSponsoredLink).toHaveBeenCalledTimes(2)
    expect(claimSponsoredLink).toHaveBeenLastCalledWith(
      paylinkDeps,
      "frag",
      expect.any(Function),
      "proof",
    )
    expect(progress.stage.mock.calls.map(([s]) => s)).toEqual(["building"])
    expect(trackClaimProgress).toHaveBeenCalledTimes(2)
    expect(progress.done).toHaveBeenCalledWith("0xclaimtx")
    expect(clearClaimStash).toHaveBeenCalledWith("frag")
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it("a claim that fails after signing reports through the row alone", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let rejectClaim!: (e: unknown) => void
    claimSponsoredLink.mockImplementation(async (_deps, _fragment, advance) => {
      advance("building")
      advance("proving")
      return new Promise<string>((_, reject) => {
        rejectClaim = reject
      })
    })
    await render()
    await act(async () => button("Accept")?.click())
    await act(async () => provingProgress.emitSigningStart())
    await act(async () => provingProgress.emitSigningEnd())
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()

    // Lands before Home has re-rendered without the fragment: still no prompt, no sheet.
    await act(async () => rejectClaim(new Error("boom")))
    expect(progress.fail).toHaveBeenCalledWith("boom")
    expect(showReportableError).not.toHaveBeenCalled()
    expect(showErrorModal).not.toHaveBeenCalled()
    expect(button("Accept")).toBeUndefined()
    expect(container.textContent).not.toContain("Claim your payment")
    await act(async () => root.render(<Harness fragment={null} onDone={onDone} />))
    expect(container.textContent).toBe("")
    expect(openPanel).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
    expect(clearClaimStash).not.toHaveBeenCalled()
  })

  it("a passkey cancellation restores the prompt with no failure sheet", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    const cancelled = Object.assign(new Error("Cancelled"), { name: "NotAllowedError" })
    claimSponsoredLink.mockRejectedValueOnce(cancelled)
    await render()
    await act(async () => button("Accept")?.click())
    expect(progress.cancel).toHaveBeenCalledOnce()
    expect(progress.fail).not.toHaveBeenCalled()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(showErrorModal).not.toHaveBeenCalled()
    expect(button("Accept")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("an email mismatch keeps its own sheet", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    decodeLink.mockReturnValue(emailLink)
    const mismatch = new EmailMismatchError({ lockedTo: "satoshi@gmail.com" })
    obtainEmailClaimProof.mockRejectedValueOnce(mismatch)
    await render()
    await act(async () => button("Claim with Google")?.click())
    expect(progress.fail).toHaveBeenCalledWith(mismatch.message)
    expect(showErrorModal).toHaveBeenCalledWith({
      title: "Email mismatch",
      message: "This link is locked to satoshi@gmail.com. Sign in with that account and try again.",
      context: "paylink:claim",
    })
    expect(showReportableError).not.toHaveBeenCalled()
    expect(claimSponsoredLink).not.toHaveBeenCalled()
    expect(button("Claim with Google")).toBeDefined()
  })

  it("a claim-window revert keeps its own explanation", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    isWindowRevert.mockReturnValue(true)
    claimSponsoredLink.mockRejectedValueOnce(new Error("Assertion failed: not claimable yet"))
    await render()
    await act(async () => button("Accept")?.click())
    expect(progress.fail).toHaveBeenCalledWith(PAYLINK_NOT_CLAIMABLE_YET_MESSAGE)
    expect(showErrorModal).toHaveBeenCalledWith({
      title: "Not claimable yet",
      message: PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
      context: "paylink:claim",
    })
    expect(showReportableError).not.toHaveBeenCalled()
    expect(button("Accept")).toBeDefined()
  })

  it("an already-claimed link offers no claim actions", async () => {
    decodeLink.mockReturnValue({ ...directLink, status: "claimed" })
    await render()
    expect(container.textContent).toContain("Someone already claimed these funds")
    expect(button("Accept")).toBeUndefined()
    expect(button("Go to wallet")).toBeDefined()
  })

  it("closes itself when the fragment does not decode", async () => {
    decodeLink.mockImplementation(() => {
      throw new Error("bad fragment")
    })
    await render()
    expect(onDone).toHaveBeenCalled()
    expect(clearClaimStash).toHaveBeenCalled()
  })
})
