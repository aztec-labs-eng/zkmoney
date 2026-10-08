import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"

const DEFAULT = { source: "default", isDefault: true }
const CUSTOM = { source: "settings", isDefault: false }
const state = vi.hoisted(() => ({
  phone: true,
  fresh: false as boolean | undefined,
  navigate: vi.fn(),
  claimFragment: null as string | null,
  clearClaimStash: vi.fn(),
  endpoints: {} as Record<"node" | "l1Rpc" | "enclave", { source: string; isDefault: boolean }>,
  savings: { available: false, position: null as unknown, hydrated: false, moves: [] as unknown[] },
  savingsLedger: undefined as
    | {
        putIn: bigint
        takenOut: bigint
        counted: number
        shares: bigint
        excluded: { withdrawalLocalId: string; reason: string; backfilling: boolean }[]
      }
    | undefined,
}))
vi.mock("../src/features/operations/operations", async () =>
  (await import("./support/fakeOperations")).fakeOperationsModule(),
)
vi.mock("react-router-dom", async (original) => ({
  ...(await original<typeof import("react-router-dom")>()),
  useNavigate: () => state.navigate,
}))
vi.mock("../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => state.phone }))
vi.mock("@obsidion/front-core", () => ({
  useBalance: () => ({ walletBalance: "0", balanceKnown: true }),
  useSavings: () => state.savings,
  useSavingsPosition: () => ({
    position: state.savings.position,
    hydrated: state.savings.hydrated,
  }),
  isPaylinkWindowRevert: () => false,
  INTERRUPTED_ERRORS: {},
  // Flat between reads: the estimate is the last read value.
  projectValueAtomic: (value: bigint) => value,
  // As the real one: unknown while a counted move lacks its figure.
  savingsEarned: (
    ledger: { putIn: bigint; takenOut: bigint; excluded: unknown[] },
    valueNow: bigint,
  ) => (ledger.excluded.length ? undefined : valueNow + ledger.takenOut - ledger.putIn),
  savingsEarningsPending: (ledger: { excluded: { backfilling: boolean }[] }) =>
    ledger.excluded.length > 0 && ledger.excluded.every((e) => e.backfilling),
  useAztecContext: () => ({}),
  useContractServiceContext: () => ({}),
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
}))
vi.mock("@obsidion/web-ds", () => ({
  Shimmer: ({ children }: { children?: React.ReactNode }) => (
    <span data-testid="shimmer">{children}</span>
  ),
  Icon: () => null,
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: ReactNode }) => (
    <div>
      {label}
      {value}
    </div>
  ),
  GradientSpinner: () => <i data-icon="spinner" />,
  LiquidGlassPill: ({ label }: { label: string }) => <span>{label}</span>,
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  HomeQuickActionsRow: ({ actions }: { actions: { title: string; onClick: () => void }[] }) => (
    <div>
      {actions.map((a) => (
        <button key={a.title} onClick={a.onClick}>
          {a.title}
        </button>
      ))}
    </div>
  ),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "alice" }),
}))
vi.mock("../src/features/onboarding/LostRegistrationNoticeCard", () => ({
  LostRegistrationNoticeCard: () => <div>Recover registration</div>,
}))
vi.mock("../src/features/onboarding/RegistrationDepositPrompt", () => ({
  RegistrationDepositPrompt: () => null,
}))
vi.mock("../src/features/onboarding/openRegistration", () => ({
  useRegistrationDepositOwed: () => false,
}))
vi.mock("../src/features/onboarding/SecureNameNoticeCard", () => ({
  SecureNameNoticeCard: () => <div>Secure name</div>,
  RegisterNameCard: () => <div>Register name</div>,
}))
vi.mock("../src/features/contacts/ShareTagModal", () => ({ ShareTagModal: () => null }))
// The Move sheet has its own suite; its import graph reads front-core constants this mock lacks.
vi.mock("../src/features/savings/MoveFundsSheet", () => ({ MoveFundsSheet: () => null }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", nodeUrl: "http://node", endpoints: state.endpoints }),
}))
vi.mock("../src/features/onboarding/registrationDepositSeed", () => ({
  healRegistrationDeposits: vi.fn(),
}))
vi.mock("../src/features/paylink/claimStash", () => ({
  peekClaimStash: () => state.claimFragment,
  clearClaimStash: (fragment?: string) => state.clearClaimStash(fragment),
}))
const claimSponsoredLink = vi.fn(
  async (_deps: unknown, _fragment: string, _onStage: (stage: string) => void) => "0xclaimtx",
)
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  decodeLink: (fragment: string) => ({
    fragment,
    amount: "100",
    status: "unclaimed",
    flavor: "direct",
    claimableFrom: 0,
  }),
  claimSponsoredLink: (...args: Parameters<typeof claimSponsoredLink>) =>
    asOperation(claimSponsoredLink, "paylink-claim")(...args),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => "0xme" } }),
}))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => 1_000 }))
// The ticket signup's review continuation is out of scope here: Home's phone layout is the subject.
vi.mock("../src/features/paylink/ticketContinuation", () => ({
  ticketSignupContinuation: () => null,
  ticketSignupCommitted: () => false,
  pendingTicketRegistration: () => false,
  onTicketRegistrationsChanged: () => () => {},
  ticketHoldNotice: () => undefined,
}))
vi.mock("../src/features/withdraw/freshAddressAvailability", () => ({
  useFreshAddressAvailable: () => state.fresh,
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  getWithdrawalStore: () => ({ list: () => [], onListChanged: () => () => {} }),
}))
vi.mock("../src/features/onboarding/registrationTerms", () => ({
  PAYLINK_TICKET_REFUSED_MESSAGE: "this payment's ticket did not waive the tag price",
  useDepositSkim: () => undefined,
  useSweepDeductions: () => undefined,
  commitRegistrationProverTip: () => {},
  useRegistrationTerms: () => null,
  committedProverTip: () => 0n,
}))
vi.mock("../src/features/withdraw/speedChoice", () => ({ SpeedRow: () => null }))
vi.mock("../src/features/paylink/registrationProverTip", () => ({
  useRegistrationSpeed: () => ({
    choice: { loading: false, speed: "faster", setSpeed: () => {}, settled: false, pricedTip: 0n },
    outcome: { proverTip: 0n },
  }),
}))
vi.mock("../src/features/onboarding/steps/ClaimReviewStep", () => ({ ClaimReviewStep: () => null }))
vi.mock("../src/features/onboarding/webRegistration", () => ({
  useRegistrationPublishStalled: () => false,
}))
vi.mock("../src/features/broadcasts/BroadcastStatusRow", () => ({ BroadcastStatusRow: () => null }))
vi.mock("../src/features/broadcasts/useOweRegistrationBroadcast", () => ({
  useOweRegistrationBroadcast: () => {},
}))
// Ethereum withdrawals and email verification have separate flow tests.
vi.mock("../src/features/paylink/ClaimToL1Modal", () => ({ ClaimToL1Modal: () => null }))
vi.mock("../src/features/paylink/emailClaim", () => ({ obtainEmailClaimProof: vi.fn() }))
vi.mock("@obsidion/sdk", () => ({
  decodePaylinkInline: vi.fn(),
  EmailMismatchError: class EmailMismatchError extends Error {},
}))
vi.mock("../src/lib/explorer", () => ({ l2TxUrl: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: vi.fn(),
  showReportableError: vi.fn(),
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
vi.mock("../src/ui/prefs", () => ({ useHideBalances: () => [false, vi.fn()] }))
vi.mock("../src/ui/hooks", async (original) => ({
  ...(await original<typeof import("../src/ui/hooks")>()),
  writeClipboard: vi.fn(),
}))
vi.mock("../src/ui/screens/useActivityEntries", () => ({
  useActivityEntries: () => ({
    entries: [
      { id: "request", incomingRequest: true, node: (<div>Incoming request</div>) as ReactNode },
    ],
    savingsEntries: [],
    savingsHydrated: true,
    savingsLedger: state.savingsLedger,
    hydrated: true,
  }),
}))
import { HomeScreen } from "../src/ui/screens/HomeScreen"
import { resetRunningClaimsForTests } from "../src/features/paylink/useClaimLinkFlow"
import { asOperation, endSigningAndHandOff } from "./support/handOff"
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.clearAllMocks()
  state.claimFragment = null
  state.fresh = false
  state.endpoints = { node: DEFAULT, l1Rpc: DEFAULT, enclave: DEFAULT }
  state.savings = { available: false, position: null, hydrated: false, moves: [] }
  state.savingsLedger = undefined
  claimSponsoredLink.mockImplementation(async () => "0xclaimtx")
  resetRunningClaimsForTests()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const click = (label: string) =>
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click())
const labeled = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const renderHome = async (phone: boolean, path = "/") => {
  state.phone = phone
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <HomeScreen />
      </MemoryRouter>,
    ),
  )
}
const expectNoLegacyClaim = () => {
  expect(host.querySelector(".ww-claim-toast, .zkm-toast")).toBeNull()
  expect(host.querySelector(".ww-home-txns")).toBeNull()
  expect(host.textContent).toContain("Deposit funds")
}
describe("phone Home rail alternatives", () => {
  it.each([true, false])(
    "preserves payment routes and real notices with phone=%s",
    async (phone) => {
      await renderHome(phone)
      const actions = [...host.querySelectorAll("button")]
        .map((b) => b.textContent)
        .filter((t) => ["Deposit", "Receive", "Send", "Withdraw"].includes(t!))
      expect(actions).toEqual(
        phone
          ? ["Deposit", "Receive", "Send", "Withdraw"]
          : ["Deposit", "Send", "Receive", "Withdraw"],
      )
      for (const action of ["Deposit", "Receive", "Send", "Withdraw"]) {
        click(action)
        expect(state.navigate).toHaveBeenLastCalledWith(`/${action.toLowerCase()}`)
      }
      expect(host.textContent).toContain("Recover registration")
      expect(host.textContent).toContain("Secure name")
      expect(host.textContent).toContain("Register name")
      expect(host.textContent!.indexOf("Incoming request")).toBeLessThan(
        host.textContent!.indexOf("Deposit funds"),
      )
      expectNoLegacyClaim()
      for (const text of [
        "Invite friends",
        "iOS app release",
        "Quick actions",
        "Send money to anyone via paylink",
        "Share your @tag",
      ]) {
        expect(host.textContent!.includes(text)).toBe(!phone)
      }
      expect(host.querySelector(".ww-home__rail") !== null).toBe(!phone)
    },
  )

  it("the invite card confirms a copied link, and Share falls back to the clipboard", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    const press = (label: string) =>
      act(async () => {
        ;[...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click()
      })
    await renderHome(false)
    await press("Copy link")
    expect(writeText).toHaveBeenCalledWith("https://invite.zk.money/@alice")
    expect(host.textContent).toContain("Copied!")

    await press("Share")
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain("Link copied!")
  })

  it.each([true, false])(
    "dismisses the real claim modal without a rail reminder with phone=%s",
    async (phone) => {
      state.claimFragment = "claim"
      await renderHome(phone)
      expect(host.querySelector('[role="dialog"][aria-label="Claim your payment"]')).not.toBeNull()
      expect(host.querySelector(".ww-home__rail")?.querySelector('[role="dialog"]')).toBeFalsy()
      expectNoLegacyClaim()

      click("Decline")
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
      expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
      expect(claimSponsoredLink).not.toHaveBeenCalled()
      expectNoLegacyClaim()
    },
  )

  it.each([true, false])(
    "hands the claim from Home to the bell only after successful signing with phone=%s",
    async (phone) => {
      state.claimFragment = "claim"
      let finish!: (hash: string) => void
      claimSponsoredLink.mockImplementation((_deps, _fragment, onStage) => {
        onStage("building")
        onStage("proving")
        return new Promise<string>((resolve) => {
          finish = resolve
        })
      })
      await renderHome(phone)
      click("Accept")
      expect(host.querySelector('[role="dialog"][aria-label="Claiming payment"]')).not.toBeNull()
      expectNoLegacyClaim()

      act(() => provingProgress.emitSigningStart())
      expect(host.textContent).toContain("Confirm with passkey")
      act(() => provingProgress.emitSigningEnd(undefined, true))
      expect(host.querySelector('[role="dialog"][aria-label="Claiming payment"]')).not.toBeNull()

      act(() => provingProgress.emitSigningStart())
      await endSigningAndHandOff()
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expectNoLegacyClaim()

      await act(async () => finish("0xclaimtx"))
      expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
      expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
      expect(host.querySelector('[role="dialog"]')).toBeNull()
    },
  )

  it.each([true, false])(
    "closes Home's claim modal on a no-sign settlement with phone=%s",
    async (phone) => {
      state.claimFragment = "claim"
      await renderHome(phone)
      await act(async () => click("Accept"))
      expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
      expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expectNoLegacyClaim()
    },
  )
})

describe("Savings Home", () => {
  it("shows Main's empty state with Savings words when there are no moves", async () => {
    state.savings = {
      available: true,
      position: { shares: 0n, value: 0n, sharePrice: 10n ** 18n, readAt: 1 },
      hydrated: true,
      moves: [],
    }
    await renderHome(true, "/savings")
    const cta = host.querySelector(".ww-home__cta")!
    expect(cta).not.toBeNull()
    expect(cta.querySelector(".ww-home__deposit-art")).not.toBeNull()
    expect(cta.textContent).toContain("Add funds")
    expect(cta.textContent).toContain("From Main")
    expect(host.textContent).not.toContain("Deposit funds")
    expect(host.querySelector(".ww-home-txns")).toBeNull()
  })
})

describe("Savings earnings", () => {
  const WAD = 10n ** 18n
  const funded = {
    available: true,
    position: { shares: 100n * WAD, value: 1000n * WAD, sharePrice: 10n * WAD, readAt: 1 },
    hydrated: true,
    moves: [],
  }
  const ledger = (putIn: bigint, takenOut = 0n, counted = 1) => ({
    putIn,
    takenOut,
    counted,
    shares: 100n * WAD,
    excluded: [] as { withdrawalLocalId: string; reason: string; backfilling: boolean }[],
  })
  it("says what the position earned to date: its value plus what left, less what was put in", async () => {
    state.savings = funded
    state.savingsLedger = ledger(980n * WAD, 30n * WAD, 2)
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe("+$50.00 earned")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.hasAttribute("data-positive")).toBe(true)
  })

  it("shows a tiny gain as +$0.00, and keeps showing once everything has moved out", async () => {
    state.savings = funded
    state.savingsLedger = ledger(1000n * WAD - 1n)
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe("+$0.00 earned")
    state.savings = { ...funded, position: { ...funded.position, shares: 0n, value: 0n } }
    state.savingsLedger = ledger(100n * WAD, 103n * WAD, 2)
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe("+$3.00 earned")
  })

  it("shows no figure before the moves are read, while the position loads, with a move missing its figures, or with nothing to count", async () => {
    state.savings = funded
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards")).toBeNull()
    // The position's value is not known yet: nothing to subtract from, so nothing shows.
    state.savings = { ...funded, position: null, hydrated: false }
    state.savingsLedger = ledger(752n * WAD, 0n, 1)
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards")).toBeNull()
    // A counted move whose figures are gone for good: the total is unknown, never the full value.
    state.savings = funded
    state.savingsLedger = {
      ...ledger(0n, 0n, 1),
      excluded: [{ withdrawalLocalId: "w1", reason: "no vault event", backfilling: false }],
    }
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards")).toBeNull()
    state.savings = { ...funded, position: { ...funded.position, shares: 0n, value: 0n } }
    state.savingsLedger = ledger(0n, 0n, 0)
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards")).toBeNull()
    expect(host.textContent).not.toContain("earned")
  })

  it("says it is calculating while a move's figures are still being read from its escrow run", async () => {
    state.savings = funded
    state.savingsLedger = {
      ...ledger(0n, 0n, 1),
      excluded: [{ withdrawalLocalId: "w1", reason: "no net or burn figures", backfilling: true }],
    }
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe(
      "Calculating earnings…",
    )
    expect(host.querySelector(".ww-earn-hero__rewards b")?.hasAttribute("data-positive")).toBe(
      false,
    )
  })

  it("ticks a gain's small digits like the balance, so a tiny gain visibly moves", async () => {
    state.savings = {
      ...funded,
      position: {
        ...funded.position,
        value: 1000n * WAD + 58n * 10n ** 14n,
        apy: 0.055,
        readAt: Date.now(),
      },
    }
    state.savingsLedger = ledger(1000n * WAD)
    await renderHome(true, "/savings")
    const figure = host.querySelector(".ww-earn-hero__rewards b")!
    expect(figure.textContent).toBe("+$0.005800000 earned")
    expect(figure.querySelector("small")?.textContent).toBe("5800000")
    expect(figure.hasAttribute("data-positive")).toBe(true)
  })

  it("folds How it works away until opened, then shows the bullets, facts and rate charts", async () => {
    state.savings = { ...funded, position: { ...funded.position, apy: 0.055, readAt: Date.now() } }
    await renderHome(true, "/savings")
    const card = host.querySelector(".ww-savings__card")!
    expect(card.textContent).toContain("5.5% current APY")
    expect(card.textContent).toContain("Rate is variable")
    const toggle = card.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    expect(toggle.textContent).toBe("How it works")
    expect(card.querySelector(".ww-savings__points")).toBeNull()
    expect(card.textContent).not.toContain("Funds are swapped to USDS")
    expect(card.textContent).not.toContain("Rate history")
    act(() => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(card.querySelectorAll(".ww-savings__points li")).toHaveLength(3)
    expect(card.textContent).toContain("Funds are swapped to USDS")
    expect(card.textContent).toContain("Variable, set by Sky governance")
    expect(card.querySelector('[aria-label="Yearly savings rate"]')?.textContent).toContain(
      "2026 so far",
    )
    expect(card.textContent).toContain("Where the yield comes from")
    expect(card.textContent).toContain("Rate history, backing and risks")
    act(() => toggle.click())
    expect(card.querySelector(".ww-savings__points")).toBeNull()
  })

  it("shows lifetime earnings once everything has moved out, from the rebuilt moves' vault figures", async () => {
    // In 254.71, out 254.73, in 752.70, out 752.75: a $0.07 gain and nothing left in the vault.
    state.savings = { ...funded, position: { ...funded.position, shares: 0n, value: 0n } }
    state.savingsLedger = {
      putIn: 25471n * 10n ** 16n + 75270n * 10n ** 16n,
      takenOut: 25473n * 10n ** 16n + 75275n * 10n ** 16n,
      counted: 4,
      shares: 0n,
      excluded: [],
    }
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe("+$0.07 earned")
  })

  it("says it is calculating while the last move out is still in flight after a full move out", async () => {
    state.savings = { ...funded, position: { ...funded.position, shares: 0n, value: 0n } }
    state.savingsLedger = {
      putIn: 25471n * 10n ** 16n + 75270n * 10n ** 16n,
      takenOut: 25473n * 10n ** 16n,
      counted: 4,
      shares: 0n,
      excluded: [
        { withdrawalLocalId: "w4", reason: "burn sent, not yet mined", backfilling: true },
      ],
    }
    await renderHome(true, "/savings")
    expect(host.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe(
      "Calculating earnings…",
    )
  })

  it("says in the console why nothing shows, with every input, once per change", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    try {
      state.savings = { ...funded, position: null, hydrated: false }
      state.savingsLedger = ledger(752n * WAD, 0n, 1)
      await renderHome(true, "/savings")
      expect(host.querySelector(".ww-earn-hero__rewards")).toBeNull()
      const lines = info.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.startsWith("[savings] earnings hidden:"))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain("hydrated=false")
      expect(lines[0]).toContain("position=none")
      expect(lines[0]).toContain("estimate=none")
      expect(lines[0]).toContain("counted 1")
    } finally {
      info.mockRestore()
    }
  })

  it("puts the APY pill and the earned figure on one row under the balance", async () => {
    state.savings = { ...funded, position: { ...funded.position, apy: 0.055, readAt: Date.now() } }
    state.savingsLedger = ledger(980n * WAD)
    await renderHome(true, "/savings")
    const row = host.querySelector(".ww-home__balance > .ww-home__balance-meta")
    expect(row?.querySelector(".ww-pill")?.textContent).toBe("5.5% APY")
    // Ticking like the balance: the whole figure, then the small digits (six at a $20 figure).
    expect(row?.querySelector(".ww-earn-hero__rewards b")?.textContent).toBe("+$20.00000000 earned")
    expect(row?.querySelector(".ww-earn-hero__rewards small")?.textContent).toBe("000000")
  })
})

describe("Home quick actions", () => {
  const FRESH = "Withdraw to a fresh address"
  const PAYLINK = "Create payment link"

  it.each([false, undefined])(
    "shows the paylink slide alone, unpaged, with fresh=%s",
    async (fresh) => {
      state.fresh = fresh
      await renderHome(false)
      expect(labeled(FRESH)).toBeNull()
      expect(labeled("Scroll back")).toBeNull()
      expect(labeled("Scroll forward")).toBeNull()
      expect(labeled(PAYLINK)!.textContent).not.toContain("1/1")
      act(() => labeled(PAYLINK)!.click())
      expect(state.navigate).toHaveBeenLastCalledWith("/links/new")
    },
  )

  it("leads with the fresh-address slide when the deployment offers it", async () => {
    state.fresh = true
    await renderHome(false)
    const labels = [...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))
    expect(labels.filter((l) => l === FRESH || l === PAYLINK)).toEqual([FRESH, PAYLINK])
    expect(labeled("Scroll back")).not.toBeNull()
    expect(labeled("Scroll forward")).not.toBeNull()
    expect(labeled(FRESH)!.textContent).toContain("1/2")
    expect(labeled(PAYLINK)!.textContent).toContain("2/2")

    act(() => labeled(FRESH)!.click())
    expect(state.navigate).toHaveBeenLastCalledWith("/withdraw/fresh")
    act(() => labeled(PAYLINK)!.click())
    expect(state.navigate).toHaveBeenLastCalledWith("/links/new")
  })

  it("moves the row one slide per arrow click", async () => {
    // jsdom has no scrollBy and no layout.
    const proto = HTMLElement.prototype as { scrollBy?: unknown; clientWidth?: number }
    const scrollBy = vi.fn()
    proto.scrollBy = scrollBy
    Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => 346 })
    try {
      state.fresh = true
      await renderHome(false)
      act(() => labeled("Scroll forward")!.click())
      act(() => labeled("Scroll back")!.click())
      expect(scrollBy.mock.calls.map(([to]) => to.left)).toEqual([346, -346])
    } finally {
      delete proto.scrollBy
      delete proto.clientWidth
    }
  })
})

describe("custom endpoints pill", () => {
  const pill = () =>
    host.querySelector(".ww-home__balance-label")?.textContent?.match(/Custom.*/)?.[0]

  it.each([true, false])(
    "shows nothing while every endpoint is the default, phone=%s",
    async (phone) => {
      await renderHome(phone)
      expect(pill()).toBeUndefined()
    },
  )

  it.each([
    [{ node: CUSTOM, l1Rpc: DEFAULT, enclave: DEFAULT }, "Custom node"],
    [{ node: DEFAULT, l1Rpc: CUSTOM, enclave: DEFAULT }, "Custom RPC"],
    [{ node: DEFAULT, l1Rpc: DEFAULT, enclave: CUSTOM }, "Custom enclave"],
    [{ node: CUSTOM, l1Rpc: CUSTOM, enclave: DEFAULT }, "Custom node, RPC"],
    [{ node: CUSTOM, l1Rpc: CUSTOM, enclave: CUSTOM }, "Custom node, RPC, enclave"],
  ])("names the custom endpoints %j as %s", async (endpoints, label) => {
    state.endpoints = endpoints
    await renderHome(true)
    expect(pill()).toBe(label)
  })

  it("opens Settings on tap", async () => {
    state.endpoints = { node: CUSTOM, l1Rpc: DEFAULT, enclave: DEFAULT }
    await renderHome(false)
    click("Custom node")
    expect(state.navigate).toHaveBeenLastCalledWith("/settings")
  })

  it("opens Settings under the desktop bridge too", async () => {
    vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
    state.endpoints = { node: CUSTOM, l1Rpc: DEFAULT, enclave: CUSTOM }
    await renderHome(true)
    expect(host.querySelector('a[href="/desktop-settings"]')).toBeNull()
    click("Custom node, enclave")
    expect(state.navigate).toHaveBeenLastCalledWith("/settings")
  })
})
