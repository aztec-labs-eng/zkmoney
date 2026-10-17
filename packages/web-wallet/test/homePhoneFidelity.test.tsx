import { createContext, act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"

const DEFAULT = { source: "default", isDefault: true }
const CUSTOM = { source: "settings", isDefault: false }
const state = vi.hoisted(() => ({
  phone: true,
  registrationPending: false,
  balanceReads: 0,
  navigate: vi.fn(),
  claimFragment: null as string | null,
  clearClaimStash: vi.fn(),
  endpoints: {} as Record<"node" | "l1Rpc" | "enclave", { source: string; isDefault: boolean }>,
  savings: { available: false, position: null as unknown, hydrated: false, moves: [] as unknown[] },
  activityReads: 0,
  savingsEntries: [] as { id: string; ts: number; render: () => ReactNode }[],
  savingsHydrated: true,
  growing: false,
  arriving: { main: 0n, savings: 0n },
  savingsLedger: undefined as
    | {
        basis: bigint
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
vi.mock("@obsidion/front-core", async (original) => {
  const { savingsEarned, savingsEarningsPending } = await original<typeof import("@obsidion/front-core")>()
  return {
    useBalance: () => {
      state.balanceReads++
      return { walletBalance: "0", balanceKnown: true }
    },
    useSavings: () => state.savings,
    useSavingsPosition: () => ({
      position: state.savings.position,
      hydrated: state.savings.hydrated,
    }),
    isPaylinkWindowRevert: () => false,
    INTERRUPTED_ERRORS: {},
    // Flat between reads: the estimate is the last read value.
    // A micro-dollar a millisecond while a test asks the value to grow.
    projectValueAtomic: (value: bigint, readAt: number, now: number) =>
      state.growing ? value + BigInt(now - readAt) * 10n ** 12n : value,
    savingsEarned,
    savingsEarningsPending,
    useAztecContext: () => ({}),
    useContractServiceContext: () => ({}),
    formatDateLabel: () => "Today",
    formatTimeLabel: () => "14:32",
  }
})
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children, className }: { children: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
  ActivityRowVariantContext: createContext("card"),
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
  HomeQuickActionsRow: ({
    actions,
  }: {
    actions: { title: string; onClick: () => void; highlighted?: boolean }[]
  }) => (
    <div className="zkm-quick-actions">
      {actions.map((a) => (
        <button
          key={a.title}
          className={`zkm-quick-action${a.highlighted ? " zkm-quick-action--highlighted" : ""}`}
          onClick={a.onClick}
        >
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
vi.mock("../src/features/onboarding/SecureNameNoticeCard", () => ({
  RegisterNameCard: () => <div>Register name</div>,
}))
vi.mock("../src/features/onboarding/ActivationHome", () => ({
  ActivationHome: () => <div>Activation home</div>,
}))
// The Move sheet has its own suite; its import graph reads front-core constants this mock lacks.
vi.mock("../src/features/savings/MoveFundsSheet", () => ({
  MoveFundsSheet: ({ direction }: { direction: string }) => (
    <div data-testid="move-sheet" data-direction={direction} />
  ),
}))
// The calculator has its own suite; here only that Home opens it.
vi.mock("../src/features/savings/EarningsCalculator", async (original) => ({
  ...(await original<typeof import("../src/features/savings/EarningsCalculator")>()),
  EarningsCalculatorSheet: () => <div data-testid="calculator-sheet" />,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", nodeUrl: "http://node", endpoints: state.endpoints }),
}))
vi.mock("../src/features/onboarding/registrationDepositSeed", () => ({
  healRegistrationDeposits: vi.fn(),
}))
vi.mock("../src/features/onboarding/registrationRederive", () => ({
  discoverRegistrationDeposits: vi.fn(async () => 0),
}))
vi.mock("../src/features/paylink/claimStash", () => ({
  peekClaimStash: () => state.claimFragment,
  peekTicketSignup: () => null,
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
  VoucherReadError: class VoucherReadError extends Error {},
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => "0xme" } }),
}))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => 1_000 }))
vi.mock("../src/features/paylink/ticketContinuation", () => ({
  ticketSignupContinuation: () => null,
  ticketSignupCommitted: () => false,
  pendingTicketRegistration: () => false,
  onTicketRegistrationsChanged: () => () => {},
  ticketHoldNotice: () => undefined,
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
  useTagPresentationPending: () => state.registrationPending,
  useRegistrationPublishStalled: () => false,
}))
vi.mock("../src/features/broadcasts/BroadcastStatusRow", () => ({ BroadcastStatusRow: () => null }))
vi.mock("../src/features/broadcasts/useOweRegistrationBroadcast", () => ({
  useOweRegistrationBroadcast: () => {},
}))
// Ethereum withdrawals and email verification have separate flow tests.
vi.mock("../src/features/paylink/ClaimToL1Modal", () => ({ ClaimToL1Modal: () => null }))
vi.mock("../src/features/paylink/emailClaim", () => ({ obtainEmailClaimProof: vi.fn() }))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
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
  useActivityEntries: () => {
    state.activityReads++
    return {
      entries: [
        { id: "request", incomingRequest: true, render: () => (<div>Incoming request</div>) as ReactNode },
      ],
      savingsEntries: state.savingsEntries,
      savingsHydrated: state.savingsHydrated,
      savingsLedger: state.savingsLedger,
      arriving: state.arriving,
      hydrated: true,
    }
  },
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
  state.registrationPending = false
  state.balanceReads = 0
  state.claimFragment = null
  state.endpoints = { node: DEFAULT, l1Rpc: DEFAULT, enclave: DEFAULT }
  state.savings = { available: false, position: null, hydrated: false, moves: [] }
  state.savingsLedger = undefined
  state.savingsEntries = []
  state.savingsHydrated = true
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
describe("Home account page", () => {
  it("keeps the payment-link claim available during activation without mounting the account", async () => {
    state.registrationPending = true
    state.claimFragment = "claim"
    await renderHome(false)
    expect(host.querySelector('[role="dialog"][aria-label="Claim your payment"]')).not.toBeNull()
    expect(host.textContent).toContain("Activation home")
    expect(host.querySelector(".ww-home__account")).toBeNull()
    expect(state.balanceReads).toBe(0)
  })

  it.each([true, false])(
    "replaces activation with the account only after identity settlement, phone=%s",
    async (phone) => {
      state.registrationPending = true
      await renderHome(phone)
      expect(host.textContent).toContain("Activation home")
      expect(host.querySelector(".ww-home__account")).toBeNull()
      expect(host.querySelector("[data-testid='wallet-balance']")).toBeNull()
      expect(state.balanceReads).toBe(0)
      await renderHome(phone)
      expect(host.textContent).toContain("Activation home")
      expect(state.balanceReads).toBe(0)

      state.registrationPending = false
      await renderHome(phone)
      expect(host.textContent).not.toContain("Activation home")
      expect(host.querySelectorAll("[data-testid='wallet-balance']")).toHaveLength(1)
      expect(host.querySelectorAll("[data-testid='home-page']")).toHaveLength(1)
      expect(state.balanceReads).toBeGreaterThan(0)
    },
  )

  it.each([true, false])("opens payment routes from Home with phone=%s", async (phone) => {
    await renderHome(phone)
    for (const action of ["Deposit", "Receive", "Send", "Withdraw"]) {
      click(action)
      expect(state.navigate).toHaveBeenLastCalledWith(
          action === "Send" || action === "Receive" ? "/payments" : `/${action.toLowerCase()}`,
        )
    }
  })

  it.each([true, false])("dismisses the real claim modal with phone=%s", async (phone) => {
    state.claimFragment = "claim"
    await renderHome(phone)
    expect(host.querySelector('[role="dialog"][aria-label="Claim your payment"]')).not.toBeNull()

    click("Decline")
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
    expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
    expect(claimSponsoredLink).not.toHaveBeenCalled()
  })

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

      act(() => provingProgress.emitSigningStart())
      expect(host.textContent).toContain("Confirm with passkey")
      act(() => provingProgress.emitSigningEnd(undefined, true))
      expect(host.querySelector('[role="dialog"][aria-label="Claiming payment"]')).not.toBeNull()

      act(() => provingProgress.emitSigningStart())
      await endSigningAndHandOff()
      expect(host.querySelector('[role="dialog"]')).toBeNull()

      await act(async () => finish("0xclaimtx"))
      expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
      expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
      expect(host.querySelector('[role="dialog"]')).toBeNull()
    },
  )

  it.each([true, false])("closes Home's claim modal on a no-sign settlement with phone=%s", async (phone) => {
    state.claimFragment = "claim"
    await renderHome(phone)
    await act(async () => click("Accept"))
    expect(state.clearClaimStash).toHaveBeenCalledTimes(1)
    expect(state.clearClaimStash).toHaveBeenCalledWith("claim")
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe("Savings Home", () => {
  const empty = {
    available: true,
    position: { shares: 0n, value: 0n, sharePrice: 10n ** 18n, readAt: 1 },
    hydrated: true,
    moves: [],
  }
  it.each([true, false])("opens the Savings move and calculator sheets with phone=%s", async (phone) => {
    state.savings = empty
    await renderHome(phone, "/?account=savings")
    const actions = [...host.querySelectorAll<HTMLButtonElement>(".zkm-quick-action")]
    act(() => actions[0].click())
    expect(host.querySelector('[data-testid="move-sheet"]')?.getAttribute("data-direction")).toBe("in")
    act(() => actions[1].click())
    expect(host.querySelector('[data-testid="move-sheet"]')?.getAttribute("data-direction")).toBe("out")
    act(() => actions[2].click())
    expect(host.querySelector('[data-testid="calculator-sheet"]')).not.toBeNull()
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
  const ledger = (basis: bigint, counted = 1) => ({
    basis,
    counted,
    shares: 100n * WAD,
    excluded: [] as { withdrawalLocalId: string; reason: string; backfilling: boolean }[],
  })
  it.each([true, false])(
    "uses the balance-label account picker with both balances and their total, phone=%s",
    async (phone) => {
      state.savings = funded
      state.arriving = { main: 5n * WAD, savings: 7n * WAD }
      try {
        await renderHome(phone)
        const picker = host.querySelector<HTMLButtonElement>(
          '.ww-home__balance-label button[aria-label="Select account"]',
        )!
        expect(picker.textContent).toBe("Main Account")
        expect(host.querySelector(".ww-home__account > .ww-account-switcher")).toBeNull()
        act(() => picker.click())
        const options = host.querySelectorAll<HTMLButtonElement>('[role="option"]')
        expect(options[0].querySelector("strong")?.textContent).toBe("$5.00")
        expect(options[1].querySelector("strong")?.textContent).toBe("$1,007.00")
        expect(host.querySelector(".ww-account-switcher__total b")?.textContent).toBe("$1,012.00")
        act(() => options[1].click())
        expect(state.navigate).toHaveBeenCalledWith("/?account=savings")
        expect(host.querySelector('[role="listbox"]')).toBeNull()
      } finally {
        state.arriving = { main: 0n, savings: 0n }
      }
    },
  )
  it("ticks the balance and the earnings without rebuilding the activity feed", async () => {
    vi.useFakeTimers()
    try {
      state.growing = true
      state.savings = { ...funded, position: { ...funded.position, apy: 0.05, readAt: Date.now() } }
      state.savingsLedger = ledger(980n * WAD)
      await renderHome(true, "/?account=savings")
      const digits = () => host.querySelector('[data-testid="savings-balance"] small')?.textContent
      const earned = () => host.querySelector(".ww-home__earned small")?.textContent
      const before = { reads: state.activityReads, digits: digits(), earned: earned() }
      expect(before.digits).toBeTruthy()
      await act(async () => void (await vi.advanceTimersByTimeAsync(600)))
      expect(digits()).not.toBe(before.digits)
      expect(earned()).not.toBe(before.earned)
      expect(state.activityReads).toBe(before.reads)
    } finally {
      state.growing = false
      vi.useRealTimers()
    }
  })

  it("opens the Savings account's full history from its View all", async () => {
    state.savings = funded
    state.savingsEntries = [{ id: "m1", ts: 1, render: () => <div key="m1">Moved</div> }]
    await renderHome(true, "/?account=savings")
    click("View all")
    expect(state.navigate).toHaveBeenCalledWith("/activity?account=savings")
  })
})

describe("custom endpoints pill", () => {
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
