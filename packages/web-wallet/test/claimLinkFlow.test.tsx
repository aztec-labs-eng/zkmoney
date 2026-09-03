import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  ActivityListRow: ({
    counterparty,
    timestamp,
    amount,
  }: {
    counterparty: string
    timestamp: string
    amount: string
  }) => (
    <div>
      {counterparty} · {timestamp} · {amount}
    </div>
  ),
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
  Toast: ({
    kind,
    message,
    actionLabel,
    onAction,
    onDismiss,
  }: {
    kind: string
    message: string
    actionLabel?: string
    onAction?: () => void
    onDismiss?: () => void
  }) => (
    <div data-toast={kind}>
      <span>{message}</span>
      {actionLabel && (
        <button type="button" onClick={onAction}>
          {actionLabel}
        </button>
      )}
      {onDismiss && <button type="button" aria-label="Dismiss toast" onClick={onDismiss} />}
    </div>
  ),
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
}))

vi.mock("@obsidion/front-core", () => ({
  isPaylinkWindowRevert: () => false,
  useAztecContext: () => ({}),
  useContractServiceContext: () => ({}),
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
}))

type Stage = (s: string) => void
const decodeLink = vi.fn()
const viewLink = vi.fn()
const claimSponsoredLink = vi.fn(
  async (_deps: unknown, _fragment: string, _setStage: Stage, _proof?: unknown) => {},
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
  decodePaylinkInline: () => ({ email: "satoshi@gmail.com" }),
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
  const flow = useClaimLinkFlow(fragment, onDone)
  return (
    <div>
      <div data-testid="toast">{flow.toast}</div>
      <div data-testid="pending">{flow.pendingRow?.node}</div>
      {flow.modal}
    </div>
  )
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
  const toast = () => container.querySelector<HTMLElement>("[data-toast]")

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
      "Confirm your email to securely receive funds in your account",
    )
    expect(container.textContent).toContain("or")
    expect(button("Claim with Google")).toBeDefined()
    await act(async () => button("Claim with Apple")?.click())
    expect(showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Not available yet" }),
    )
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("collapses to the rail toast when proving starts, reopens, and lands as success", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: () => void
    claimSponsoredLink.mockImplementation(
      async (_deps: unknown, _fragment: string, advance: Stage) => {
        advance("building")
        advance("proving")
        await new Promise<void>((r) => {
          resolveClaim = r
        })
      },
    )

    await render()
    await act(async () => button("Accept")?.click())
    // Auto-collapsed: progress toast + pending row, no sheet.
    expect(toast()?.dataset.toast).toBe("progress")
    expect(container.textContent).toContain("Preparing...")
    expect(container.textContent).toContain("Receiving via paylink")
    expect(container.textContent).toContain("+$100")
    expect(container.textContent).not.toContain("Claim your payment")

    await act(async () => button("Open")?.click())
    expect(container.textContent).toContain("Proving — this can take a minute")
    expect(container.textContent).toContain("Don't close this screen")
    await act(async () => button("Cancel")?.click())
    expect(toast()?.dataset.toast).toBe("progress")

    await act(async () => resolveClaim())
    expect(toast()?.dataset.toast).toBe("success")
    expect(container.textContent).toContain("All set, receiving now.")
    expect(clearClaimStash).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain("Receiving via paylink")
    expect(onDone).not.toHaveBeenCalled()

    const dismiss = container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss toast"]')
    await act(async () => dismiss?.click())
    expect(onDone).toHaveBeenCalledOnce()
  })

  it("a second Accept in the same batch does not start a second claim", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: () => void
    claimSponsoredLink.mockImplementation(
      () =>
        new Promise<void>((r) => {
          resolveClaim = r
        }),
    )
    await render()
    await act(async () => {
      button("Accept")?.click()
      button("Accept")?.click()
    })
    expect(claimSponsoredLink).toHaveBeenCalledOnce()
    await act(async () => resolveClaim())
    expect(toast()?.dataset.toast).toBe("success")
  })

  it("a remount during an in-flight claim attaches to it instead of re-prompting", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: () => void
    let advance!: Stage
    claimSponsoredLink.mockImplementation(
      (_deps: unknown, _fragment: string, onStage: Stage) =>
        new Promise<void>((r) => {
          advance = onStage
          resolveClaim = r
        }),
    )
    await render()
    await act(async () => button("Accept")?.click())
    await act(async () => advance("building"))
    expect(button("Cancel")).toBeDefined()

    // Leave Home and come back while the stash still holds the fragment.
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    expect(button("Accept")).toBeUndefined()
    expect(toast()?.dataset.toast).toBe("progress")
    expect(container.textContent).toContain("Receiving via paylink")

    // The new mount follows the stages and the outcome of the original call.
    await act(async () => advance("submitting"))
    await act(async () => button("Open")?.click())
    expect(container.textContent).toContain("Submitting to the network")
    await act(async () => resolveClaim())
    expect(claimSponsoredLink).toHaveBeenCalledOnce()
    expect(toast()?.dataset.toast).toBe("success")
  })

  it("a claim that outlives its prompt clears only its own stash entry", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    let resolveClaim!: () => void
    claimSponsoredLink.mockImplementation(
      async (_deps: unknown, _fragment: unknown, setStage: unknown) => {
        await new Promise<void>((r) => {
          resolveClaim = r
        })
        ;(setStage as (s: string) => void)("submitting")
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

    await act(async () => resolveClaim())
    expect(clearClaimStash).toHaveBeenCalledWith("fragA")
    expect(clearClaimStash).not.toHaveBeenCalledWith("fragB")
    // B's prompt is untouched by A settling: no stage label, no success toast.
    expect(toast()).toBeNull()
    expect(container.textContent).not.toContain("Submitting to the network")
    expect(button("Accept")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("a failed claim reopens the prompt behind an error toast", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    claimSponsoredLink.mockRejectedValueOnce(new Error("boom"))
    await render()
    await act(async () => button("Accept")?.click())
    expect(toast()?.dataset.toast).toBe("error")
    expect(container.textContent).toContain("Something went wrong!")
    expect(button("Accept")).toBeDefined()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(clearClaimStash).not.toHaveBeenCalled()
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
