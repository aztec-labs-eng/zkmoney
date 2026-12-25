// Guards: no signup or claim on an unread, failed or spent check or below the threshold; privacy.
import React, { act } from "react"
import type { Root } from "react-dom/client"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest"
import {
  memoryStore,
  peekTicketSignup,
  stashTicketSignup,
  TICKET_STASH_KEY,
  type GoldenTicketOffer,
  type QueryState,
  type Store,
} from "@obsidion/front-core"
import type { LinkPageState } from "@obsidion/wallet-features/flows/paylink/linkPageTransition"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import type { Analytics } from "../../../../src/lib/analytics"
import { tabStash } from "../../../../src/platform/storage/tabStash"

/** Per-test voucher answer: undefined = the chain read is still in flight; `error`: it failed. */
const voucher: { uses: number | undefined; deps: unknown; error?: string; retry: () => void } = {
  uses: 0,
  deps: { _id: "deps" },
  retry: vi.fn(),
}
/** A cash-out this browser already made for the link under test. */
const withdrawal: { record: unknown } = { record: undefined }
/** What the bell was handed: how it opens entries, and which it shows. */
const bell: {
  openEntry?: (entry: unknown) => (() => void) | null
  scope?: { entry: (entry: unknown) => boolean; operation: (id: string) => boolean }
} = {}

vi.mock("../../../../../wallet-features/src/flows/paylink/usePaylinkDeps", () => ({
  useLinkExitDeps: () => voucher.deps,
  useLinkWithdrawal: () => withdrawal.record,
  usePaylinkKit: () => undefined,
}))
/** The network's offer: null = no tickets, undefined = still loading, or failed with a retry. */
const offer: {
  value: { threshold: string; schedule: { fee: string; minDeposit: string } } | null | undefined
  failed: boolean
  retry: () => void
} = {
  value: null,
  failed: false,
  retry: vi.fn(),
}
/** Whether the link's ticket already bought a registration on this tab. */
const committed = { value: false }
/** Whether the link's ticket signup already has a registration or a saved account. */
const resumable = { value: false }
/** This browser already saw the link's ticket refused as spent. */
const spent = { value: false }
vi.mock("../../../../../wallet-features/src/flows/paylink/ticketSpent", () => ({
  ticketKnownSpent: () => spent.value,
}))
vi.mock("../../../../../wallet-features/src/flows/paylink/ticketContinuation", () => ({
  ticketSignupCommitted: () => committed.value,
  ticketSignupResumable: () => resumable.value,
}))
/** L2 tip seconds; undefined = the clock has not been read. Links default to an open window. */
const chain: { now: number | undefined } = { now: 1_000 }
vi.mock("../../../../../wallet-features/src/flows/paylink/usePolledChainSeconds", () => ({
  usePolledChainSeconds: () => chain.now,
}))
/** The router state the page opened with: a signup elsewhere may have chosen its account. */
const route = vi.hoisted(() => ({ state: null as unknown }))
vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ state: route.state }),
}))
vi.mock("../../../../src/ui/paylink/ClaimProgressModal", () => ({
  ClaimProgressModal: ({ record }: { record: { localId: string } }) => (
    <div data-testid="receipt">{record.localId}</div>
  ),
  hasClaimReceipt: (record: { phase: string }) => record.phase === "done",
}))
vi.mock("../../../../src/ui/shell/NotificationsBell/NotificationsBell", () => ({
  NotificationsBell: (props: typeof bell) => {
    Object.assign(bell, props)
    return <div data-testid="bell" />
  },
}))
vi.mock("../../../../../wallet-features/src/flows/paylink/paylinkExit", () => ({
  cashOutLink: vi.fn(),
  linkWithdrawalIdentity: (fragment: string) => ({ id: fragment }),
}))
vi.mock("../../../../src/ui/withdraw/WithdrawalDetailModal", () => ({
  withdrawalStatus: () => ({ label: "Releasing on Ethereum", badge: "pending" }),
}))
vi.mock("../../../../src/ui/onboarding/InvitationChrome", () => ({
  InvitationChrome: ({
    actions,
    children,
  }: {
    actions?: React.ReactNode
    children?: React.ReactNode
  }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
}))
vi.mock("../../../../src/ui/onboarding/OnboardingScreen/OnboardingScreen", () => ({
  OnboardingScreen: ({
    inviteHeader,
    onExit,
    ticketSignup,
  }: {
    inviteHeader?: React.ReactNode
    onExit?: () => void
    ticketSignup?: boolean
  }) => (
    <div data-testid={ticketSignup ? "ticket-signup" : "signup"}>
      {inviteHeader}
      {onExit && <button onClick={onExit}>exit</button>}
    </div>
  ),
}))
vi.mock("../../../../src/ui/paylink/ClaimToL1Modal", () => ({
  ClaimToL1Modal: ({
    onClose,
    onClaimInstead,
  }: {
    onClose: () => void
    onClaimInstead?: () => void
  }) => (
    <div data-testid="cash-out">
      <button onClick={onClose}>close</button>
      {onClaimInstead && <button onClick={onClaimInstead}>claim instead</button>}
    </div>
  ),
}))
// The DS drags in liquid-glass optics jsdom can't render; this test is about which CTA appears.
vi.mock("@obsidion/web-ds", () => ({
  TextLink: ({
    children,
    href,
    onClick,
    disabled,
    testId,
  }: {
    children?: React.ReactNode
    href?: string
    onClick?: () => void
    disabled?: boolean
    testId?: string
  }) =>
    href ? (
      <a href={href} data-testid={testId} onClick={onClick}>
        {children}
      </a>
    ) : (
      <button type="button" data-testid={testId} disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  Icon: () => null,
  Shimmer: ({ children }: { children?: React.ReactNode }) => <div data-skeleton>{children}</div>,
  SkeletonBlock: () => <div aria-hidden />,
  Spinner: () => <div data-testid="spinner" />,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { PaylinkVisitorScreen } = await import(
  "../../../../src/ui/paylink/PaylinkVisitorScreen/PaylinkVisitorScreen"
)
const { closeTestSession, pageRoot } = await import("../../../support/page")
const { testAnalytics } = await import("../../../support/analytics")
const { openTestSession } = await import("../../../support/session")

/** A Query entry that holds what the test last set, and calls `refresh` on a refresh. */
const heldEntry = <T,>(refresh: () => void) => {
  const store = memoryStore<QueryState<T>>({ status: "pending", refreshing: false })
  const entry = { ...store.readonly, name: "held", refresh, read: () => new Promise<T>(() => {}) }
  return { entry, set: store.set }
}
/** An answer, unread, or a failed read. */
const stateOf = <T,>(value: T | undefined, error: unknown): QueryState<T> =>
  error !== undefined
    ? { status: "failed", error, refreshing: false }
    : value === undefined
    ? { status: "pending", refreshing: false }
    : { status: "ready", value, refreshing: false }

/** Another link's ticket marker this tab still holds: only a clear drops it, only a stash replaces it. */
const STALE = JSON.stringify({ fragment: "other", schedule: { fee: "5", minDeposit: "0" } })
/** The ticket signup marker the screen left for this link. */
const marker = () => peekTicketSignup(tabStash)
/** Neither stashed a ticket signup nor cleared one. */
const untouched = () => tabStash.get(TICKET_STASH_KEY) === STALE

const link = (over: Record<string, unknown> = {}) =>
  ({
    url: "http://test/link#frag",
    fragment: "frag",
    amount: "25",
    status: "unclaimed",
    flavor: "direct",
    claimableFrom: 0,
    ...over,
  } as never)

let container: HTMLDivElement
let root: Root
let fireEvent: MockInstance<Analytics["fireEvent"]>
let vouchers: ReturnType<typeof heldEntry<number>>
let offers: ReturnType<typeof heldEntry<GoldenTicketOffer | null>>
let linkPage: Store<LinkPageState>
const analyticsSpies: MockInstance[] = []

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  const analytics = testAnalytics()
  fireEvent = vi.spyOn(analytics, "fireEvent").mockImplementation(() => {})
  analyticsSpies.push(
    fireEvent,
    vi.spyOn(analytics, "fireOnboardingEvent").mockImplementation(() => {}),
    vi.spyOn(analytics, "reportLanding").mockImplementation(() => {}),
  )
  sessionStorage.clear()
  tabStash.set(TICKET_STASH_KEY, STALE)
  spent.value = false
  committed.value = false
  resumable.value = false
  route.state = null
  offer.value = null
  offer.failed = false
  voucher.error = undefined
  voucher.uses = 0
  voucher.deps = { _id: "deps" }
  withdrawal.record = undefined
  bell.openEntry = undefined
  bell.scope = undefined
  chain.now = 1_000
  // A visitor's session, with the wallet and the contracts built for the voucher read.
  closeTestSession()
  const session = openTestSession({ wallet: {}, contractService: {} })
  vouchers = heldEntry(() => voucher.retry())
  offers = heldEntry(() => offer.retry())
  Object.defineProperty(session, "linkVouchers", {
    configurable: true,
    value: () => vouchers.entry,
  })
  Object.defineProperty(session, "page", {
    configurable: true,
    value: { ...session.page, ticketOffer: offers.entry },
  })
  linkPage = memoryStore<LinkPageState>({
    link: null,
    unsupported: false,
    handoff: false,
    statusSettled: true,
    noteMissed: false,
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  for (const spy of analyticsSpies.splice(0)) spy.mockRestore()
})

/** Shows the page as the link page holds it, with the voucher and offer reads as the test set them. */
const render = ({
  link,
  statusSettled = true,
  noteMissed = false,
  onRetryStatus = vi.fn(),
}: {
  link: PaymentLink
  statusSettled?: boolean
  noteMissed?: boolean
  onRetryStatus?: () => void
}) =>
  act(async () => {
    vouchers.set(stateOf(voucher.uses, voucher.error))
    offers.set(stateOf(offer.value, offer.failed ? "failed" : undefined))
    linkPage.set({ ...linkPage.get(), link, statusSettled, noteMissed })
    root.render(
      <PaylinkVisitorScreen
        link={link}
        linkPage={linkPage.readonly}
        onRetryStatus={onRetryStatus}
      />,
    )
  })

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label))

const testId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe("PaylinkVisitorScreen", () => {
  it("keeps a failed eligibility check out of signup and offers retry", async () => {
    voucher.uses = undefined
    voucher.error = "Could not check withdrawal availability"
    await render({ link: link() })
    expect(testId("signup")).toBeNull()
    expect(button("Claim to an Ethereum wallet")?.disabled).toBe(true)
    expect(button("Receive to zk.money")).toBeTruthy()
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    act(() => button("Try again")!.click())
    expect(voucher.retry).toHaveBeenCalledOnce()
  })

  it("withholds the Ethereum claim until its window is known to be open", async () => {
    voucher.uses = 1
    chain.now = undefined
    await render({ link: link() })
    expect(button("Claim to an Ethereum wallet")?.disabled).toBe(true)

    chain.now = 1_000
    await render({ link: link({ claimableFrom: 1_000 }) })
    expect(button("Claim to an Ethereum wallet")?.disabled).toBe(true)
    expect(button("Claim to an Ethereum wallet")?.textContent).toContain("Ready to claim in 0:30")

    await render({ link: link({ claimableFrom: 970 }) })
    expect(button("Claim to an Ethereum wallet")?.disabled).toBe(false)
  })

  it("with a ticket on offer, the account option waits for the voucher read; a signup then keeps its page", async () => {
    voucher.uses = undefined
    offer.value = { threshold: "1", schedule: { fee: "5", minDeposit: "0" } }
    await render({ link: link() })
    // The ticket's claim is paid by the voucher, so the option promises nothing before the read.
    expect(button("Receive to zk.money")?.disabled).toBe(true)
    expect(container.textContent).toContain("Checking what this link pays for")
    act(() => button("Receive to zk.money")!.click())
    expect(testId("ticket-signup")).toBeNull()

    voucher.uses = 1
    await render({ link: link() })
    expect(button("Receive to zk.money")?.disabled).toBe(false)
    expect(container.textContent).toContain("Instant. Your balance stays private.")
    act(() => button("Receive to zk.money")!.click())
    expect(testId("ticket-signup")).toBeTruthy()
    expect(marker()?.fragment).toBe("frag")

    // A read that later answers none does not swap the wizard under the visitor.
    voucher.uses = 0
    await render({ link: link() })
    expect(testId("ticket-signup")).toBeTruthy()
    expect(testId("signup")).toBeNull()
    expect(marker()?.fragment).toBe("frag")
  })

  it("a spent voucher opens the ordinary signup even with a ticket on offer", async () => {
    voucher.uses = 0
    offer.value = { threshold: "1", schedule: { fee: "5", minDeposit: "0" } }
    await render({ link: link() })
    expect(testId("signup")).toBeTruthy()
    expect(testId("ticket-signup")).toBeNull()
    expect(marker()).toBeNull()
    expect(fireEvent).not.toHaveBeenCalledWith("paylink_visitor_chose", expect.anything())
  })

  it("holds the account choice until the ticket offer is read, then honours a late offer", async () => {
    voucher.uses = 1
    offer.value = undefined
    await render({ link: link() })
    expect(container.textContent).toContain("Checking what this link pays for")
    expect(container.textContent).not.toContain("Instant. Your balance")
    expect(button("Receive to zk.money")?.disabled).toBe(true)
    act(() => button("Receive to zk.money")!.click())
    expect(testId("signup")).toBeNull()
    expect(testId("ticket-signup")).toBeNull()
    expect(untouched()).toBe(true)

    offer.value = { threshold: "1", schedule: { fee: "5", minDeposit: "0" } }
    await render({ link: link() })
    expect(button("Receive to zk.money")?.disabled).toBe(false)
    act(() => button("Receive to zk.money")!.click())
    expect(marker()?.fragment).toBe("frag")
    expect(testId("ticket-signup")).toBeTruthy()
  })

  it("a failed offer read offers retry, and never starts the paid signup on a guess", async () => {
    voucher.uses = 1
    offer.value = undefined
    offer.failed = true
    await render({ link: link() })
    expect(container.textContent).toContain("Couldn't check what this link pays for")
    expect(container.textContent).not.toContain("Instant. Your balance")
    expect(button("Receive to zk.money")?.disabled).toBe(false)
    act(() => button("Receive to zk.money")!.click())
    expect(offer.retry).toHaveBeenCalledOnce()
    expect(testId("signup")).toBeNull()
    expect(testId("ticket-signup")).toBeNull()
    expect(untouched()).toBe(true)
    expect(fireEvent).not.toHaveBeenCalledWith("paylink_visitor_chose", expect.anything())

    // The retry settled on a confirmed absence: the ordinary signup is the right answer now.
    offer.failed = false
    offer.value = null
    await render({ link: link() })
    act(() => button("Receive to zk.money")!.click())
    expect(tabStash.get(TICKET_STASH_KEY)).toBeNull()
    expect(testId("signup")).toBeTruthy()
  })

  describe("the ticket's threshold, checked before the signup starts", () => {
    const ONE = 10n ** 18n
    const ticketOffer = (threshold: bigint) => ({
      threshold: threshold.toString(),
      schedule: { fee: "5", minDeposit: "0" },
    })
    /** Nothing a ticket signup starts with happened. */
    const nothingStarted = () => {
      expect(untouched()).toBe(true)
      expect(fireEvent).not.toHaveBeenCalledWith("paylink_visitor_chose", expect.anything())
      expect(testId("ticket-signup")).toBeNull()
      expect(testId("signup")).toBeNull()
    }

    it("a note below the threshold keeps the ticket signup shut and names the minimum", async () => {
      voucher.uses = 1
      offer.value = ticketOffer(30n * ONE)
      await render({ link: link() })
      const account = button("Receive to zk.money")!
      expect(account.disabled).toBe(true)
      expect(account.textContent).toContain(
        "This payment is below the $30 minimum for a new account.",
      )
      expect(account.textContent).not.toContain("Instant. Your balance")
      act(() => account.click())
      nothingStarted()

      // The Ethereum claim is still there, without a way back into the signup.
      expect(button("Claim to an Ethereum wallet")?.disabled).toBe(false)
      act(() => button("Claim to an Ethereum wallet")!.click())
      expect(testId("cash-out")).toBeTruthy()
      expect(button("claim instead")).toBeUndefined()
      // The network does not pay this visitor's registration.
      expect(fireEvent).toHaveBeenCalledWith("paylink_visitor_chose", {
        choice: "ethereum",
        ticket: false,
      })
    })

    it("waits for the note's amount, then retries the status read that stopped without it", async () => {
      voucher.uses = 1
      offer.value = ticketOffer(ONE)
      const onRetryStatus = vi.fn()
      const unread = link({ amount: undefined, claimableFrom: undefined })
      await render({ link: unread, statusSettled: false, onRetryStatus })
      const account = () => button("Receive to zk.money")!
      expect(account().disabled).toBe(true)
      expect(account().textContent).toContain("Checking what this link pays for")
      expect(account().querySelector('[aria-busy="true"]')).toBeTruthy()
      act(() => account().click())
      nothingStarted()

      await render({ link: unread, statusSettled: true, onRetryStatus })
      expect(account().disabled).toBe(false)
      expect(account().textContent).toContain("Couldn't check what this link pays for")
      act(() => account().click())
      expect(onRetryStatus).toHaveBeenCalledOnce()
      nothingStarted()

      await render({ link: link(), onRetryStatus })
      act(() => account().click())
      expect(marker()?.fragment).toBe("frag")
      expect(testId("ticket-signup")).toBeTruthy()
    })

    it.each([
      ["below the threshold", link()],
      ["not read", link({ amount: undefined })],
    ])(
      "a link whose ticket signup already bound an account goes straight back into it with the note %s",
      async (_, open) => {
        voucher.uses = 1
        offer.value = ticketOffer(30n * ONE)
        resumable.value = true
        await render({ link: open })
        expect(marker()?.fragment).toBe("frag")
        expect(testId("ticket-signup")).toBeTruthy()
      },
    )

    it.each<[string, { paid?: true }, () => void]>([
      ["a paid signup, with a ticket now on offer", { paid: true }, () => {}],
      ["a ticket signup, with the voucher now read as spent", {}, () => (voucher.uses = 0)],
    ])("a reload resumes %s, in the mode it saved", async (_, mode, arrange) => {
      voucher.uses = 1
      offer.value = ticketOffer(20n * ONE)
      resumable.value = true
      const saved = { fragment: "frag", schedule: { fee: "5", minDeposit: "0" }, ...mode }
      stashTicketSignup(tabStash, saved)
      arrange()
      await render({ link: link() })
      expect(marker()).toEqual(saved)
      expect(testId("ticket-signup")).toBeTruthy()
    })

    it("a ticket known spent is no ticket: the account option opens the ordinary signup", async () => {
      voucher.uses = 1
      offer.value = ticketOffer(20n * ONE)
      spent.value = true
      await render({ link: link() })
      expect(container.textContent).not.toContain("Instant. Your balance")
      act(() => button("Receive to zk.money")!.click())
      expect(marker()).toBeNull()
      expect(testId("signup")).toBeTruthy()
    })
  })

  it("the bell shows this link's cash-out only: a shared browser's other entries stay out", async () => {
    voucher.uses = 0
    withdrawal.record = {
      localId: "w1",
      operationId: "op-mine",
      recipient: `0x${"dd".repeat(20)}`,
      phase: "finalizing_l1",
      messages: [{ released: false }],
    }
    await render({ link: link({ status: "claimed" }) })
    const withdrawalEntry = (sourceId: string) => ({
      id: `bridge:withdrawal:${sourceId}`,
      target: { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId },
    })
    const scope = bell.scope!
    expect(scope.entry(withdrawalEntry("w1"))).toBe(true)
    expect(scope.entry({ id: "operation:op-mine", target: { type: "transfer.pending" } })).toBe(
      true,
    )
    // Another visitor's cash-out on this browser, and everything that is not this cash-out.
    expect(scope.entry(withdrawalEntry("w0"))).toBe(false)
    expect(scope.entry({ id: "operation:op-other", target: { type: "transfer.pending" } })).toBe(
      false,
    )
    expect(
      scope.entry({
        id: "bridge:deposit:0xsipa",
        target: { type: "bridge.txDetail", bridgeKind: "deposit", sourceId: "w1" },
      }),
    ).toBe(false)
    expect(
      scope.entry({ id: "transfer:receive:0xabc", target: { type: "transfer.txDetail" } }),
    ).toBe(false)
    expect(scope.operation("op-mine")).toBe(true)
    expect(scope.operation("op-other")).toBe(false)
  })
})
