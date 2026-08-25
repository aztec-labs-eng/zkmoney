/** `/link#<fragment>` serves three surfaces off one route. The fragment's pinned flavor picks the
 *  screen: a group and a pot get their own, everything else gets the claim view. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const decoded: { link: { flavor: string; amount: string; status: string; url: string } } = {
  link: { flavor: "direct", amount: "12.50", status: "unclaimed", url: "https://w/link#frag" },
}

vi.mock("@obsidion/front-core", () => ({
  isPaylinkAlreadySpentRevert: () => false,
  PAYLINK_ALREADY_SPENT_MESSAGE: "spent",
  paylinkRefundEligibility: () => ({ eligible: false }),
  useAccountContext: () => ({ obsidionAccount: undefined, accountExists: false }),
  useAztecContext: () => ({ obsidionWallet: undefined, rollupAddress: undefined }),
  useContractServiceContext: () => ({ contractService: undefined }),
}))
vi.mock("@obsidion/sdk", () => ({
  decodePaylinkInline: () => ({}),
  EmailMismatchError: class extends Error {},
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  CopyableLinkRow: () => null,
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({ title }: { title: string }) => <button>{title}</button>,
  ScreenNavBar: ({ title }: { title: string }) => <h1>{title}</h1>,
  Spinner: () => null,
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: vi.fn(),
  showReportableError: vi.fn(),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({ loadOnboardedIdentity: () => null }))
vi.mock("../src/lib/analytics", () => ({ failureCode: () => "x", fireEvent: vi.fn() }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/ui/hooks", () => ({
  useAsyncAction: () => ({ busy: false, run: vi.fn() }),
  useCopy: () => ({ copied: false, copy: vi.fn() }),
  useProvingOutcome: () => {},
}))
vi.mock("../src/ui/StageProgress", () => ({ StageProgress: () => null }))
vi.mock("../src/features/paylink/emailClaim", () => ({
  emailClaimAvailable: () => true,
  obtainEmailClaimProof: vi.fn(),
}))
vi.mock("../src/features/paylink/linkRecords", () => ({ rememberLink: vi.fn() }))
vi.mock("../src/features/paylink/claimStash", () => ({ stashClaimLink: vi.fn() }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => undefined }))
vi.mock("../src/features/paylink/GroupScreen", () => ({
  GroupScreen: ({ fragment }: { fragment: string }) => <div>group screen {fragment}</div>,
}))
vi.mock("../src/features/paylink/SplitLinkScreen", () => ({
  SplitLinkScreen: ({ fragment }: { fragment: string }) => <div>pot screen {fragment}</div>,
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  claimSponsoredLink: vi.fn(),
  creatorRowFor: vi.fn(async () => null),
  decodeLink: () => decoded.link,
  emitLinkOpened: vi.fn(),
  refundSponsoredLink: vi.fn(),
  viewLink: vi.fn(async () => decoded.link),
}))

const { LinkViewScreen } = await import("../src/features/paylink/LinkViewScreen")

describe("LinkViewScreen flavor routing", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (fragment: string) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${fragment}`]}>
          <LinkViewScreen />
        </MemoryRouter>,
      )
    })
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("routes a group fragment to the group screen", async () => {
    decoded.link = { ...decoded.link, flavor: "group" }
    await render("groupfrag")
    expect(container.textContent).toContain("group screen groupfrag")
  })

  it("routes a split fragment to the pot screen", async () => {
    decoded.link = { ...decoded.link, flavor: "split" }
    await render("potfrag")
    expect(container.textContent).toContain("pot screen potfrag")
  })

  it("leaves an ordinary paylink on the claim view", async () => {
    decoded.link = { ...decoded.link, flavor: "direct" }
    await render("directfrag")
    expect(container.textContent).toContain("Payment link")
    expect(container.textContent).not.toContain("group screen")
    expect(container.textContent).not.toContain("pot screen")
  })
})
