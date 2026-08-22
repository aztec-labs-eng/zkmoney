import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
  DoubleCheckIcon: () => <i data-icon="double-check" />,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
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
  useAztecContext: () => ({}),
  useContractServiceContext: () => ({}),
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
}))

const decodeLink = vi.fn()
const viewLink = vi.fn()
const claimSponsoredLink = vi.fn(async () => {})
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  decodeLink: (f: string) => decodeLink(f),
  viewLink: (...a: unknown[]) => viewLink(...a),
  claimSponsoredLink: (...a: unknown[]) => claimSponsoredLink(...a),
}))
const obtainEmailClaimProof = vi.fn(async () => "proof")
vi.mock("../src/features/paylink/emailClaim", () => ({
  obtainEmailClaimProof: (...a: unknown[]) => obtainEmailClaimProof(...a),
}))
let paylinkDeps: unknown
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => paylinkDeps,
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
vi.mock("../src/ui/StageProgress", () => ({
  StageProgress: () => <div>StageProgress</div>,
}))

const { ClaimLinkModal } = await import("../src/features/paylink/ClaimLinkModal")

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

describe("ClaimLinkModal", () => {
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
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  const button = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)

  async function render() {
    await act(async () => {
      root.render(<ClaimLinkModal fragment="frag" onDone={onDone} />)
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
    const link = container.querySelector<HTMLAnchorElement>("a.ww-request-detail__hash")
    expect(link?.href).toBe("https://explorer/0x0093c3aabbccddee")
  })

  it("Decline hands control back without claiming", async () => {
    await render()
    await act(async () => button("Decline")?.click())
    expect(onDone).toHaveBeenCalledOnce()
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

  it("Accept claims and lands on the claimed state", async () => {
    paylinkDeps = { account: { getAddress: () => "0xme" } }
    await render()
    await act(async () => button("Accept")?.click())
    expect(claimSponsoredLink).toHaveBeenCalled()
    expect(container.textContent).toContain("Payment claimed")
    expect(container.textContent).toContain("Claimed to your account")
    expect(button("Go to wallet")).toBeDefined()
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
  })
})
