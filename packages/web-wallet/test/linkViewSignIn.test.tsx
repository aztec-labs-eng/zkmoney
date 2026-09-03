import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from "vitest"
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
const recoverSponsoredLink = vi.fn()
const CHAIN_NOW = 1_800_000_000
const chainNowRef = { now: CHAIN_NOW }
const creatorActionRef: { action: "cancel" | "reclaim" | null } = { action: null }
const emitLinkOpened = vi.fn()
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
/** This browser's onboarded identity — null is a visitor, who gets the signup page instead. */
let identity: { handle: string; address: string } | null = null
/** The creator's own row for this link; without one an onboarded visitor is handed to Home. */
let creatorRow: unknown = null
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
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ ...accountState, retryUnlock }),
  useAztecContext: () => aztec,
  useAssetContext: () => asset,
  useContractServiceContext: () => contracts,
  isPaylinkAlreadySpentRevert: () => false,
  isPaylinkWindowRevert: () => false,
  PAYLINK_ALREADY_SPENT_MESSAGE: "already spent",
  NETWORK_STORAGE_KEY: "obsidion_network",
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({ unlock }) }))
vi.mock("../src/features/paylink/chainTime", () => ({
  CHAIN_POLL_MS: 1000,
  latestChainSeconds: async () => chainNowRef.now,
  usePolledChainSeconds: () => chainNowRef.now,
}))
vi.mock("../src/features/paylink/creatorLinkActions", () => ({
  creatorLinkAction: () => creatorActionRef.action,
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadOnboardedIdentity: () => identity,
}))
vi.mock("../src/features/paylink/PaylinkVisitorScreen", () => ({
  PaylinkVisitorScreen: () => <div data-testid="visitor" />,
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
  recoverSponsoredLink: (...args: unknown[]) => recoverSponsoredLink(...args),
  emitLinkOpened: (...args: unknown[]) => emitLinkOpened(...args),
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
  AuroraBackground: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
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
import { seedBootConfig } from "./seedBootConfig"

describe("LinkViewScreen sign-in", () => {
  beforeAll(seedBootConfig)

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
    identity = { handle: "creator", address: "0xself" }
    creatorRow = { obsidionAccountAddress: "0xself" }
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

  // Claim-funnel top: exactly one link_opened per mounted fragment, carrying only the network
  // identity and the fragment (both stay on-device; emitLinkOpened derives the hashed join key).
  it("emits link_opened once per fragment, as soon as the rollup address is known", async () => {
    await render()
    expect(emitLinkOpened).toHaveBeenCalledTimes(1)
    expect(emitLinkOpened).toHaveBeenCalledWith(ROLLUP_ADDRESS, FRAGMENT)
    await settleStatus()
    await render() // re-render with the same fragment must not re-fire
    expect(emitLinkOpened).toHaveBeenCalledTimes(1)
  })

  it("holds link_opened until the rollup address hydrates", async () => {
    aztec.rollupAddress = ""
    await render()
    expect(emitLinkOpened).not.toHaveBeenCalled()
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

  // A browser with no identity can't claim; the amount leads into signup instead.
  it("hands a visitor with no account to the signup page", async () => {
    identity = null
    creatorRow = null
    await render()
    expect(container.querySelector("[data-testid=visitor]")).not.toBeNull()
    expect(cta()).toBeNull()
  })

  it("keeps the signup page after this mount writes an identity", async () => {
    identity = null
    creatorRow = null
    await render()
    identity = { handle: "alice", address: "0xself" }
    accountState.obsidionAccount = account
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <LinkViewScreen />
        </MemoryRouter>,
      )
    })
    expect(container.querySelector("[data-testid=visitor]")).not.toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it("hands an onboarded inbound visitor to Home for the claim modal", async () => {
    creatorRow = null
    await render()
    expect(navigate).toHaveBeenCalledWith("/", { replace: true })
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

  it("offers Cancel (not Reclaim or Claim) to the creator inside the refund window", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    creatorRow = { refundableUntil: CHAIN_NOW + 100 }
    creatorActionRef.action = "cancel"
    recoverSponsoredLink.mockResolvedValue(undefined)
    await render()
    await settleStatus()
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Cancel link")
    expect(container.textContent).toContain("Nobody has claimed this link yet")
    expect(buttonNamed("Claim privately")).toBeUndefined()
    expect(buttonNamed("Reclaim funds")).toBeUndefined()
    await act(async () => cta()!.click())
    expect(recoverSponsoredLink).toHaveBeenCalledOnce()
  })

  it("tells the creator the link is not claimable yet while its grace window is open", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    creatorRow = { refundableUntil: CHAIN_NOW + 100 }
    creatorActionRef.action = "cancel"
    await render()
    await settleStatus("unclaimed", { claimableFrom: CHAIN_NOW + 100 })
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Cancel link")
    expect(container.textContent).toContain("This link is not claimable yet")
    expect(container.textContent).not.toContain("Claim available in")
  })

  it("offers Reclaim to the creator after the claim window closes", async () => {
    accountState.obsidionAccount = account
    accountState.accountExists = true
    creatorRow = { untilClaimable: CHAIN_NOW - 1 }
    creatorActionRef.action = "reclaim"
    recoverSponsoredLink.mockResolvedValue(undefined)
    await render()
    await settleStatus()
    await act(async () => {
      await Promise.resolve()
    })
    expect(cta()?.textContent).toBe("Reclaim funds")
    await act(async () => cta()!.click())
    expect(recoverSponsoredLink).toHaveBeenCalledOnce()
  })
})
