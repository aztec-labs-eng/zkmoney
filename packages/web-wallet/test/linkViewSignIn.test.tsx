import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EmailMismatchError } from "@obsidion/sdk"

const FRAGMENT = "abc123"

const navigate = vi.fn()
const unlock = vi.fn(async () => {})
const retryUnlock = vi.fn(async () => {})
const account = { getAddress: () => "0xself" }
const showErrorModal = vi.fn()
const showReportableError = vi.fn()
const obtainEmailClaimProof = vi.fn()
const claimSponsoredLink = vi.fn()
const refundSponsoredLink = vi.fn()
const cancelSponsoredLink = vi.fn()
const CHAIN_NOW = 1_800_000_000
const chainNowRef = { now: CHAIN_NOW }
const creatorActionRef: { action: "cancel" | "reclaim" | null } = { action: null }
let creatorRow: unknown = null
/** Resolves when the in-flight status check should finish — hang it to assert sign-in stays parallel. */
let resolveViewLink: ((value: unknown) => void) | undefined
const viewLinkMock = vi.fn(
  (..._args: unknown[]) =>
    new Promise((resolve) => {
      resolveViewLink = resolve
    }),
)

/** Per-test account state: no `obsidionAccount` = locked or never entered on this browser. */
const accountState: { obsidionAccount?: unknown; accountExists?: boolean } = {}
/** Decode flavor — email claim path needs this to hit obtainEmailClaimProof. */
let linkFlavor: "direct" | "email" = "direct"

// Stable identities: the screen memoizes its paylink deps off these, and fresh objects per render
// would re-fire the status effect forever. rollupAddress gates usePaylinkDeps, so tests mutate the
// field in place (identity stays stable) and beforeEach restores it.
const ROLLUP_ADDRESS = "0x" + "ab".repeat(20)
const aztec = { obsidionWallet: { node: {} }, rollupAddress: ROLLUP_ADDRESS }
const asset = { tokenService: {}, teeSigner: {} }
const contracts = { contractService: {} }

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => ({ ...accountState, retryUnlock }),
  useAztecContext: () => aztec,
  useAssetContext: () => asset,
  useContractServiceContext: () => contracts,
  isPaylinkAlreadySpentRevert: () => false,
  PAYLINK_ALREADY_SPENT_MESSAGE: "already spent",
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({ unlock }) }))
vi.mock("../src/features/paylink/chainTime", () => ({
  latestChainSeconds: async () => chainNowRef.now,
}))
vi.mock("../src/features/paylink/creatorLinkActions", () => ({
  creatorLinkAction: () => creatorActionRef.action,
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  decodeLink: (fragment: string) => ({
    id: fragment,
    url: `http://test/link#${fragment}`,
    fragment,
    amount: "5",
    status: "unclaimed",
    flavor: linkFlavor,
    createdAt: 0,
  }),
  viewLink: (...args: unknown[]) => viewLinkMock(...args),
  claimSponsoredLink: (...args: unknown[]) => claimSponsoredLink(...args),
  creatorRowFor: vi.fn(async () => creatorRow),
  refundSponsoredLink: (...args: unknown[]) => refundSponsoredLink(...args),
  cancelSponsoredLink: (...args: unknown[]) => cancelSponsoredLink(...args),
}))
vi.mock("../src/features/paylink/emailClaim", () => ({
  emailClaimAvailable: () => true,
  obtainEmailClaimProof: (...args: unknown[]) => obtainEmailClaimProof(...args),
}))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal,
  showReportableError,
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "unknown",
}))
vi.mock("../src/ui/StageProgress", () => ({ StageProgress: () => null }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: vi.fn(() => ({})),
}))
// The DS drags in liquid-glass optics jsdom can't render; the test is about which CTA appears.
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  CopyableLinkRow: ({ url }: { url: string }) => <div>{url}</div>,
  DoubleCheckIcon: () => null,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button onClick={onClick} disabled={isDisabled}>
      {title}
    </button>
  ),
  ScreenNavBar: () => null,
  Spinner: () => null,
  StatusBadge: () => null,
  Toast: () => null,
}))

const { LinkViewScreen } = await import("../src/features/paylink/LinkViewScreen")

describe("LinkViewScreen sign-in", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <LinkViewScreen />
        </MemoryRouter>,
      )
    })
  }
  const cta = () => container.querySelector("button")
  const buttonNamed = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)

  const settleStatus = async (
    status: "unclaimed" | "claimed" = "unclaimed",
    extra: Record<string, unknown> = {},
  ) => {
    await act(async () => {
      resolveViewLink?.({
        id: FRAGMENT,
        url: `http://test/link#${FRAGMENT}`,
        fragment: FRAGMENT,
        amount: "5",
        status,
        flavor: linkFlavor,
        createdAt: 0,
        ...extra,
      })
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    resolveViewLink = undefined
    linkFlavor = "direct"
    chainNowRef.now = CHAIN_NOW
    creatorActionRef.action = null
    creatorRow = null
    aztec.rollupAddress = ROLLUP_ADDRESS
    delete accountState.obsidionAccount
    delete accountState.accountExists
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    // Unblock any hung status promise so the unmount cleanup can settle.
    resolveViewLink?.({
      id: FRAGMENT,
      url: `http://test/link#${FRAGMENT}`,
      fragment: FRAGMENT,
      amount: "5",
      status: "unclaimed",
      flavor: linkFlavor,
      createdAt: 0,
    })
    await act(async () => root.unmount())
    container.remove()
  })

  it("claims directly once an account is present", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    await render()
    await settleStatus()
    expect(cta()?.textContent).toBe("Claim privately")
    expect(cta()?.disabled).toBe(false)
  })

  it("disables the claim CTA until the rollup address hydrates", async () => {
    aztec.rollupAddress = ""
    accountState.obsidionAccount = account
    accountState.accountExists = true
    await render()
    await settleStatus()
    expect(cta()?.textContent).toBe("Claim privately")
    expect(cta()?.disabled).toBe(true)
  })

  it("checks claim status without an account, and sign-in stays available while it runs", async () => {
    accountState.accountExists = true
    await render()
    expect(viewLinkMock).toHaveBeenCalledTimes(1)
    expect(viewLinkMock.mock.calls[0]?.[0]).toEqual({
      wallet: aztec.obsidionWallet,
      contractService: contracts.contractService,
    })
    expect(cta()?.textContent).toBe("Sign in with passkey")
    expect(cta()?.disabled).toBe(false)
    await act(async () => cta()!.click())
    expect(unlock).toHaveBeenCalled()
    // Still only the pre-unlock status read — unlock must not re-fire it.
    expect(viewLinkMock).toHaveBeenCalledTimes(1)
  })

  it("re-derives a memory-lost key with one passkey assertion", async () => {
    accountState.accountExists = true
    await render()
    await settleStatus()
    expect(cta()?.textContent).toBe("Sign in with passkey")
    await act(async () => cta()!.click())
    expect(unlock).toHaveBeenCalled()
    expect(retryUnlock).toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it("does not re-check claim status when the account unlocks", async () => {
    accountState.accountExists = true
    await render()
    await settleStatus()
    expect(viewLinkMock).toHaveBeenCalledTimes(1)

    accountState.obsidionAccount = account
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <LinkViewScreen />
        </MemoryRouter>,
      )
    })
    expect(viewLinkMock).toHaveBeenCalledTimes(1)
    expect(cta()?.textContent).toBe("Claim privately")
  })

  it("sends a browser with no account through /enter and back to the link", async () => {
    accountState.accountExists = false
    await render()
    await settleStatus()
    await act(async () => cta()!.click())
    expect(unlock).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })
  })

  it("surfaces an email mismatch as a notify modal — no stack, no Report", async () => {
    linkFlavor = "email"
    accountState.obsidionAccount = account
    accountState.accountExists = true
    const mismatch = new EmailMismatchError({
      signedInAs: "dave@notalawyer-labs.com",
      lockedTo: "alice@example.com",
    })
    obtainEmailClaimProof.mockRejectedValueOnce(mismatch)

    await render()
    await settleStatus()
    expect(cta()?.textContent).toBe("Sign in with Google & claim")
    expect(cta()?.disabled).toBe(false)
    await act(async () => cta()!.click())

    expect(showErrorModal).toHaveBeenCalledWith({
      title: "Email mismatch",
      message: mismatch.message,
      context: "paylink:claim",
    })
    expect(showReportableError).not.toHaveBeenCalled()
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("shows a claim countdown instead of Claim while the grace window is open", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    await render()
    await settleStatus("unclaimed", { claimableFrom: CHAIN_NOW + 100 })
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.textContent).toContain("Claim available in 1:40")
    expect(buttonNamed("Claim privately")).toBeUndefined()
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

  it("offers Claim once chain time reaches from_claimable", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    await render()
    await settleStatus("unclaimed", { claimableFrom: CHAIN_NOW })
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Claim privately")
    expect(container.textContent).not.toContain("Claim available in")
  })

  it("offers Cancel (not Reclaim or Claim) to the creator during grace", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    creatorRow = { fromClaimable: CHAIN_NOW + 100 }
    creatorActionRef.action = "cancel"
    cancelSponsoredLink.mockResolvedValue(undefined)
    await render()
    await settleStatus()
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Cancel link")
    expect(buttonNamed("Claim privately")).toBeUndefined()
    expect(buttonNamed("Reclaim funds")).toBeUndefined()
    await act(async () => cta()!.click())
    expect(cancelSponsoredLink).toHaveBeenCalledOnce()
    expect(refundSponsoredLink).not.toHaveBeenCalled()
  })

  it("offers Reclaim to the creator after the claim window closes", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    creatorRow = { untilClaimable: CHAIN_NOW - 1 }
    creatorActionRef.action = "reclaim"
    refundSponsoredLink.mockResolvedValue(undefined)
    await render()
    await settleStatus()
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Reclaim funds")
    await act(async () => cta()!.click())
    expect(refundSponsoredLink).toHaveBeenCalledOnce()
    expect(cancelSponsoredLink).not.toHaveBeenCalled()
  })
})
