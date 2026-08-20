/** The split link's pre-auth invite pane: a visitor with no wallet is routed through /enter with a
 *  `next` that returns to the link, and the CTA copy tracks whether an account record exists. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const FRAGMENT = "splitfrag"
const navigate = vi.fn()
const accountState: { accountExists?: boolean } = {}

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", () => ({
  parseEscrowAmount: vi.fn(),
  useAccountContext: () => accountState,
}))
vi.mock("@obsidion/sdk", () => ({ computeSplitProposalHash: vi.fn() }))
vi.mock("@obsidion/core/constants", () => ({ tokenDecimalsForNetwork: () => 6 }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => undefined }))
vi.mock("../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => ({
    members: [{ toString: () => "0xa" }, { toString: () => "0xb" }, { toString: () => "0xc" }],
  }),
  splitMemberIndex: () => -1,
  splitLinkStatus: vi.fn(),
  claimSplitPayoutWeb: vi.fn(),
  fundSplitLinkWeb: vi.fn(),
  reclaimSplitWeb: vi.fn(),
  signSplitPayout: vi.fn(),
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  ScreenNavBar: () => null,
  TextField: () => null,
}))

const { SplitLinkScreen } = await import("../src/features/paylink/SplitLinkScreen")

describe("SplitLinkScreen invite pane", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <SplitLinkScreen fragment={FRAGMENT} />
        </MemoryRouter>,
      )
    })
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    delete accountState.accountExists
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("invites a browser with no account through /enter and back to the link", async () => {
    accountState.accountExists = false
    await render()
    expect(container.textContent).toContain("You're invited to a shared pot")
    expect(container.textContent).toContain("3 members")
    const cta = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Create your wallet",
    )!
    await act(async () => cta.click())
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })
  })

  it("offers the open-wallet CTA when an account record exists but the wallet isn't up", async () => {
    accountState.accountExists = true
    await render()
    const cta = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Open wallet",
    )!
    await act(async () => cta.click())
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })
  })
})
