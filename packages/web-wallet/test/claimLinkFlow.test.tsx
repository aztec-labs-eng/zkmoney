import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { fireEvent } from "../src/lib/analytics"
import { GoogleSignInCancelledError } from "../src/features/paylink/googleAuth"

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

vi.mock("@obsidion/front-core", () => ({
  isPaylinkWindowRevert: () => false,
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
  async (_account: unknown, _params: unknown, _s: Stage, _signal?: AbortSignal) => "proof",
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
  EmailMismatchError: class EmailMismatchError extends Error {},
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

  it("a claim that fails before the hand-off reopens the prompt and fails the row", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    claimSponsoredLink.mockRejectedValueOnce(new Error("boom"))
    await render()
    await act(async () => button("Accept")?.click())
    expect(progress.fail).toHaveBeenCalledWith("boom")
    expect(button("Accept")).toBeDefined()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(clearClaimStash).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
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

  describe("Google sign-in cancellation", () => {
    const emailLink = { ...directLink, flavor: "email", email: "satoshi@gmail.com" }
    // A sign-in that ends only when its signal aborts, the way the popup helper does.
    const signInUntilAborted = (onStage: Stage, signal?: AbortSignal) => {
      onStage("signing-in")
      return new Promise<string>((_, reject) =>
        signal?.addEventListener("abort", () => reject(new GoogleSignInCancelledError()), {
          once: true,
        }),
      )
    }

    beforeEach(() => {
      paylinkDeps = { account: { getAddress: () => "0xme" } }
      decodeLink.mockReturnValue(emailLink)
    })

    it("the sign-in sheet offers Cancel, which aborts the attempt and restores the prompt", async () => {
      const signals: AbortSignal[] = []
      obtainEmailClaimProof.mockImplementation((_a, _p, onStage, signal) => {
        signals.push(signal!)
        return signInUntilAborted(onStage, signal)
      })
      await render()
      await act(async () => button("Claim with Google")?.click())
      expect(container.textContent).toContain("Signing in with Google")
      expect(container.textContent).not.toContain("Don't close this screen")
      expect(button("Cancel")).toBeDefined()

      await act(async () => button("Cancel")?.click())
      expect(signals[0]!.aborted).toBe(true)
      expect(button("Claim with Google")).toBeDefined()
      expect(container.textContent).not.toContain("Signing in with Google")
      expect(progress.cancel).toHaveBeenCalledOnce()
      expect(progress.fail).not.toHaveBeenCalled()
      expect(showErrorModal).not.toHaveBeenCalled()
      expect(showReportableError).not.toHaveBeenCalled()
      expect(fireEvent).not.toHaveBeenCalledWith("action_failed", expect.anything())
      expect(claimSponsoredLink).not.toHaveBeenCalled()
      expect(clearClaimStash).not.toHaveBeenCalled()
      expect(onDone).not.toHaveBeenCalled()
    })

    it("a popup closed on Google ends the attempt the same way", async () => {
      obtainEmailClaimProof.mockImplementation(async (_a, _p, onStage) => {
        onStage("signing-in")
        throw new GoogleSignInCancelledError()
      })
      await render()
      await act(async () => button("Claim with Google")?.click())
      expect(button("Claim with Google")).toBeDefined()
      expect(progress.cancel).toHaveBeenCalledOnce()
      expect(progress.fail).not.toHaveBeenCalled()
      expect(showErrorModal).not.toHaveBeenCalled()
    })

    it("a new attempt after Cancel gets a fresh signal and completes normally", async () => {
      const signals: AbortSignal[] = []
      obtainEmailClaimProof.mockImplementationOnce((_a, _p, onStage, signal) => {
        signals.push(signal!)
        return signInUntilAborted(onStage, signal)
      })
      obtainEmailClaimProof.mockImplementationOnce(async (_a, _p, onStage, signal) => {
        signals.push(signal!)
        onStage("signing-in")
        return "proof"
      })
      await render()
      await act(async () => button("Claim with Google")?.click())
      await act(async () => button("Cancel")?.click())
      await act(async () => button("Claim with Google")?.click())
      await act(async () => new Promise((r) => setTimeout(r)))
      expect(signals).toHaveLength(2)
      expect(signals[0]!.aborted).toBe(true)
      expect(signals[1]!.aborted).toBe(false)
      expect(signals[1]).not.toBe(signals[0])
      expect(claimSponsoredLink).toHaveBeenCalledOnce()
      expect(claimSponsoredLink).toHaveBeenCalledWith(
        paylinkDeps,
        "frag",
        expect.any(Function),
        "proof",
      )
      expect(progress.done).toHaveBeenCalledWith("0xclaimtx")
      expect(clearClaimStash).toHaveBeenCalledWith("frag")
    })

    it("Cancel leaves the sheet once the prove starts", async () => {
      let advance!: Stage
      obtainEmailClaimProof.mockImplementation((_a, _p, onStage) => {
        advance = onStage
        onStage("signing-in")
        return new Promise<string>(() => {})
      })
      await render()
      await act(async () => button("Claim with Google")?.click())
      expect(button("Cancel")).toBeDefined()
      await act(async () => advance("proving-jwt"))
      expect(container.textContent).toContain("Proving your email")
      expect(button("Cancel")).toBeUndefined()
      expect(container.textContent).toContain("Don't close this screen")
    })
  })
})
