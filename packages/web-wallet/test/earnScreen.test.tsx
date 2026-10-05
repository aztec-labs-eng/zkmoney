/**
 * The Earn page over the port: mounted under `EarnServiceProvider` with the mock rail, so every
 * figure and row on screen comes through `EarnService` and nothing here reads a ledger or browser
 * storage. Home is `useBalance().walletBalance` verbatim and never moves; the mock says so on the
 * page. Fake timers drive the mock's clocks: the `instant` profile lands a move on the next turn,
 * so the static cases run on it; the two flows that must be seen on the rail (a pending row, the
 * in-flight line, the sheet's hand-off) run on `fast`, whose stage delays and phase clocks are
 * real timers a test advances through.
 */
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { formatUnits } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InMemoryStorageAdapter } from "../../front-core/test/__test-helpers__/InMemoryStorageAdapter"

const state = vi.hoisted(() => ({ walletBalance: "1250.02" }))

// The real front-core earn modules, with Home pinned: the page shows this text, the mock's quote
// reads the same figure in base units.
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useBalance: () => ({ walletBalance: state.walletBalance, balanceKnown: true }),
}))
vi.mock("../src/config/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/features")>()),
  earnEnabled: true,
  earnMockRailEnabled: true,
}))
// Config resolves only after boot; the sandbox network is what a preview runs the mock on.
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/features/operations/operations", async () =>
  (await import("./support/fakeOperations")).fakeOperationsModule(),
)
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireEvent: vi.fn(),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; the page needs each control's label,
// value and disabled state, and the test ids the buttons carry.
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
    isLoading,
    testId,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
    isLoading?: boolean
    testId?: string
  }) => (
    <button type="button" data-testid={testId} disabled={isDisabled || isLoading} onClick={onClick}>
      {title}
    </button>
  ),
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange?: (on: boolean) => void }) => (
    <button type="button" role="switch" aria-checked={isOn} onClick={() => onChange?.(!isOn)} />
  ),
  ComingSoonPill: ({ label = "Coming soon" }: { label?: string }) => (
    <span className="zkm-coming-soon">{label}</span>
  ),
  ConfirmationSheetDetailRow: ({ label, value }: { label: ReactNode; value: ReactNode }) => (
    <div className="zkm-confirm-detail-row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
  StatusBadge: ({ label, badgeStyle }: { label: string; badgeStyle: string }) => (
    <span className="zkm-status-badge" data-style={badgeStyle}>
      {label}
    </span>
  ),
  StatusPill: ({ label }: { label: string }) => <span>{label}</span>,
  LiquidGlassPill: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Toast: ({ message }: { message: string }) => <div data-testid="toast">{message}</div>,
  GradientText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button type="button" aria-label={ariaLabel} onClick={onClick} />
  ),
  Icon: () => null,
  GradientSpinner: () => null,
  Spinner: () => null,
  Shimmer: () => null,
}))

import {
  EARN_ESTIMATE_TICK_MS,
  EARN_MOCK_TIMELINES,
  EarnServiceProvider,
  createMockEarnService,
  type EarnMockProfile,
  type EarnMockSpeed,
  type MockEarnService,
} from "@obsidion/front-core"
import { showReportableError } from "../src/errors/errorModal"
import { useSavingsActivityEntries } from "../src/features/earn/useSavingsActivityEntries"
import {
  HomeSavings,
  SavingsAccountLabel,
  SavingsAccountActions,
} from "../src/features/earn/HomeSavings"
import { EarnScreen } from "../src/features/earn/EarnScreen"
import { fireEvent } from "../src/lib/analytics"

function AccountSavingsActivity() {
  const { entries } = useSavingsActivityEntries()
  return (
    <div data-testid="account-savings-activity">
      {entries.map((entry) => (
        <div key={entry.id} data-direction={entry.direction} data-pending={entry.pending}>
          {entry.node}
        </div>
      ))}
    </div>
  )
}

const WAD = 10n ** 18n
/** $1,250.02 in DAI base units: the Home figure the mock's stake quote reads. */
const HOME = 1250_02n * 10n ** 16n
const NOW = new Date("2026-09-29T11:58:00Z")
const INSTANT: EarnMockProfile = { speed: "instant", scripts: new Set() }
const FAST: EarnMockProfile = { speed: "fast", scripts: new Set() }

/** A whole move on this speed's clock: the sum of its phase times (terminal phases take none). */
function moveMs(speed: EarnMockSpeed): number {
  return Object.values(EARN_MOCK_TIMELINES[speed]).reduce((sum, ms) => sum + ms, 0)
}

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("EarnScreen", () => {
  let host: HTMLDivElement
  let root: Root | undefined
  let service: MockEarnService
  let speed: EarnMockSpeed

  const text = () => host.textContent ?? ""
  const byTestId = <T extends HTMLElement>(id: string) =>
    host.querySelector<T>(`[data-testid="${id}"]`)
  const balance = () => byTestId("earn-balance")?.textContent
  const dialog = () => host.querySelector<HTMLDialogElement>('[role="dialog"]')
  const rows = () => [...host.querySelectorAll<HTMLElement>(".ww-earn-row")]
  const pendingRows = () => rows().filter((row) => row.dataset.pending !== undefined)
  const rungs = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLLIElement>(".ww-earn-row__ladder li")].map((li) => li.textContent)

  const click = (testId: string) => {
    const target = byTestId<HTMLButtonElement>(testId)
    if (!target) throw new Error(`no [data-testid="${testId}"]`)
    return act(async () => target.click())
  }
  /** The editable dollar amount, separate from the deposit slider. */
  const type = (value: string) => {
    const input = dialog()?.querySelector<HTMLInputElement>('input[aria-label="Amount"]')
    if (!input) throw new Error("no amount field in the open sheet")
    return act(async () => typeInto(input, value))
  }
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  /** Lets the debounced quote and the mock's reads land. */
  const settle = () => advance(500)
  /**
   * Through the pre-mine stages: the port call resolves, the sheet hands off and the move is on
   * the rail. Nothing on the instant profile, a second on fast.
   */
  const sent = () => advance(EARN_MOCK_TIMELINES[speed].submitting + 50)
  /**
   * Every move on the rail lands, and the estimate ticks once over the new position: a claimed
   * position is booked a hair under the quoted net (shares floored twice), and the headline reads
   * the projection, not the floor, after the first tick.
   */
  const land = () => advance(moveMs(speed) + 2 * EARN_ESTIMATE_TICK_MS)

  /** Mounts the page over a fresh mock whose stake quote reads `home` as the Home figure. */
  const render = async (home = HOME, profile = INSTANT, homeScreen = false) => {
    if (root) await act(async () => root!.unmount())
    state.walletBalance = formatUnits(home, 18)
    speed = profile.speed
    service = createMockEarnService(new InMemoryStorageAdapter(), {
      profile,
      homeBalanceAtomic: () => home,
    })
    root = createRoot(host)
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <EarnServiceProvider service={service}>
            {homeScreen ? (
              <HomeSavings>
                <SavingsAccountLabel />
                <SavingsAccountActions>{null}</SavingsAccountActions>
                <span data-testid="account-balance">${state.walletBalance}</span>
                <AccountSavingsActivity />
              </HomeSavings>
            ) : (
              <EarnScreen />
            )}
          </EarnServiceProvider>
        </MemoryRouter>,
      ),
    )
    await settle()
  }

  /** The sheet's default $1,000, confirmed and landed: the page's funded state. */
  const addThousand = async () => {
    await click("savings-add-funds")
    await settle()
    await click("earn-stake-confirm")
    await sent()
    await land()
    expect(balance()).toMatch(/^\$999\.45/)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.mocked(fireEvent).mockClear()
    vi.mocked(showReportableError).mockClear()
    // The composition root primes the store; here the test is the root.
    host = document.createElement("div")
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = undefined
    host.remove()
    vi.useRealTimers()
  })

  it("shows the compound chart and prevents moving an empty Savings balance", async () => {
    await render()
    expect(balance()).toBe("$0.00")
    expect(host.querySelector('[aria-label="Projected balance over 1 years"]')).not.toBeNull()
    expect(byTestId("calculator-total")?.textContent).toBe("$2,284.96")
    expect(text()).toContain("What $1,000 earns at 5.5% APY")
    expect(text()).not.toContain("30Y")
    expect(byTestId<HTMLButtonElement>("savings-add-funds")?.disabled).toBe(false)
    expect(byTestId<HTMLButtonElement>("savings-move-funds")?.disabled).toBe(true)
    expect(vi.mocked(fireEvent).mock.calls.map(([event]) => event)).toContain("earn_opened")
  })

  it("adds a precise slider amount through the sheet and credits the quoted net", async () => {
    await render(HOME, FAST)
    await click("savings-add-funds")
    expect(dialog()?.getAttribute("aria-label")).toBe("Move funds")
    await settle()
    const slider = dialog()?.querySelector<HTMLInputElement>('input[type="range"]')
    expect(slider?.max).toBe("1249.47")
    if (!slider) throw new Error("no deposit slider")
    await act(async () => typeInto(slider, "643.27"))
    await settle()
    expect(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Amount"]')?.value).toBe(
      "643.27",
    )
    const sheet = dialog()?.textContent ?? ""
    expect(sheet).toContain("Fee−$0.55")
    expect(sheet).not.toContain("Leaving Account fee")
    expect(sheet).not.toContain("Entering Savings fee")
    expect(sheet).toMatch(/You'll add\s*≈?\s*\$642\.72/)
    expect(sheet).toContain("Takes")
    const confirm = byTestId<HTMLButtonElement>("earn-stake-confirm")
    expect(confirm?.textContent).toBe("Move $643.27 to Savings")
    expect(confirm?.disabled).toBe(false)

    await click("earn-stake-confirm")
    // The move is recorded before the burn is proven: the sheet holds the stage line, the row is
    // already on the page, and the amount is still in Home so no in-flight line shows yet.
    expect(dialog()).not.toBeNull()
    expect(byTestId("earn-stage")?.textContent).toBe("Preparing")
    expect(pendingRows()).toHaveLength(1)
    expect(text()).not.toContain("On the way to Savings")
    await advance(100)
    expect(byTestId("earn-stage")?.textContent).toBe("Preparing your transfer")

    await sent()
    // The sheet left through the hand-off and its toast stands in. The amount has left Home and
    // is not yet in Earn, so neither headline moves: the move is its own line.
    expect(dialog()).toBeNull()
    expect(byTestId("toast")?.textContent).toContain("Adding $643.27 to Savings")
    expect(showReportableError).not.toHaveBeenCalled()
    expect(pendingRows()).toHaveLength(1)
    const row = pendingRows()[0]
    expect(row.textContent).toContain("Balance transfer")
    expect(row.textContent).toContain("Account → Savings")
    expect(row.textContent).toContain("≈ +$642.72")
    expect(rungs(row)).toEqual([])
    expect(row.textContent).toContain("Moving")
    expect(row.textContent).not.toContain("Moving funds")
    expect(text()).toContain("On the way to Savings · $643.27")
    expect(balance()).toBe("$0.00")
    expect(host.querySelector(".ww-earn-home-row")).toBeNull()
    expect(text()).not.toContain("No transactions yet")

    await land()
    expect(rows()).toHaveLength(1)
    expect(rows()[0].dataset.phase).toBe("claimed")
    expect(rows()[0].textContent).toContain("+$642.72")
    expect(rows()[0].dataset.pending).toBeUndefined()
    expect(rungs(rows()[0])).toEqual([])
    expect(text()).not.toContain("On the way to Savings")
    expect(balance()).toMatch(/^\$642\.72/)
    expect(host.querySelector(".ww-earn-home-row")).toBeNull()
    expect(byTestId<HTMLButtonElement>("savings-move-funds")?.disabled).toBe(false)
  })

  it("refuses a stake Home cannot cover, and one over the per-move limit", async () => {
    await render()
    await click("savings-add-funds")
    await type("5000")
    await settle()
    expect(dialog()?.textContent).toContain("Account balance not enough")
    expect(byTestId("earn-stake-confirm")?.textContent).toBe("Move $5,000 to Savings")
    expect(byTestId<HTMLButtonElement>("earn-stake-confirm")?.disabled).toBe(true)

    // Home covers it; the $2,500 public limit does not.
    await render(10_000n * WAD)
    expect(host.querySelector(".ww-earn-home-row")).toBeNull()
    await click("savings-add-funds")
    await type("2600")
    await settle()
    expect(dialog()?.textContent).toContain("Over the $2,500 limit")
    expect(dialog()?.textContent).not.toContain("Account balance not enough")
    expect(byTestId<HTMLButtonElement>("earn-stake-confirm")?.disabled).toBe(true)
  })

  it("withdraws to Account through the sheet, with the growth line and the shares named", async () => {
    await render(HOME, FAST)
    await addThousand()
    await click("savings-move-funds")
    expect(dialog()?.getAttribute("aria-label")).toBe("Move funds")
    await settle()
    const sheet = dialog()?.textContent ?? ""
    expect(sheet).toContain("Growth since you added funds")
    expect(sheet).toContain("zk-sUSDS")
    expect(byTestId<HTMLButtonElement>("earn-exit-confirm")?.disabled).toBe(false)

    await click("earn-exit-confirm")
    await sent()
    expect(dialog()).toBeNull()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(pendingRows()).toHaveLength(1)
    expect(pendingRows()[0].textContent).toContain("Savings → Account")
    expect(rungs(pendingRows()[0])).toEqual([])
    // Earn's side of the exit is what lands in Home: the quote's net, after the $0.55 of fees.
    expect(pendingRows()[0].textContent).toContain("≈ −$998.90")
    expect(text()).toContain("Leaving Savings · $998.90")
    // The exit above the landed stake.
    expect(rows().map((row) => row.dataset.phase === "claimed")).toEqual([false, true])

    await land()
    expect(rows().map((row) => row.dataset.phase)).toEqual(["claimed", "claimed"])
    expect(pendingRows()).toEqual([])
    expect(text()).not.toContain("Leaving Savings")
    expect(balance()).toBe("$0.00")
    expect(byTestId<HTMLButtonElement>("savings-move-funds")?.disabled).toBe(true)
    expect(host.querySelector(".ww-earn-home-row")).toBeNull()
  })

  it("keeps Home off the port: the snapshot carries no Home debit", async () => {
    await render()
    expect(service.capabilities.movesFunds).toBe(false)
    expect(service.getSnapshot()).not.toHaveProperty("homeDebitAtomic")
    await addThousand()
    expect(service.getSnapshot()).not.toHaveProperty("homeDebitAtomic")
    expect(service.getSnapshot().position?.sharesAtomic).toBeGreaterThan(0n)
    expect(host.querySelector(".ww-earn-home-row")).toBeNull()
  })
  it("shares the live Savings position with Home and swaps transfer direction", async () => {
    await render(HOME, INSTANT, true)
    const press = async (label: string) => {
      const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.getAttribute("aria-label") === label || b.textContent === label,
      )
      if (!button) throw new Error(`No ${label} button`)
      await act(async () => button.click())
    }
    expect(byTestId("account-balance")?.textContent).toBe("$1250.02")
    await press("Move")
    await settle()
    expect(dialog()?.textContent).toContain("FromAccount")
    const swap = () =>
      act(async () =>
        dialog()!.querySelector<HTMLButtonElement>('[aria-label="Swap accounts"]')!.click(),
      )
    await swap()
    await settle()
    expect(dialog()?.textContent).toContain("FromSavings")
    expect(byTestId<HTMLButtonElement>("earn-exit-confirm")!.disabled).toBe(true)
    await swap()
    await settle()
    await type("100")
    await settle()
    await click("earn-stake-confirm")
    await land()
    await advance(4500)
    expect(byTestId("account-balance")?.textContent).toBe("$1250.02")
    const accountActivity = byTestId("account-savings-activity")!
    expect(accountActivity.textContent).toContain("Account → Savings")
    expect(accountActivity.textContent).toContain("−$100.00")
    expect(
      accountActivity.querySelector('[data-direction="out"]')?.getAttribute("data-pending"),
    ).toBe("false")
    await press("Select account")
    await press("Savings")
    const first = byTestId("home-savings-balance")!.textContent!
    expect(first).toMatch(/^\$99\.45\d{4}$/)
    const eye = host.querySelector<HTMLButtonElement>('[aria-label="Toggle balance visibility"]')!
    expect(eye.textContent).toBe("")
    await act(async () => eye.click())
    expect(byTestId("home-savings-balance")?.textContent).toBe("$••••••")
    await act(async () => eye.click())
    await advance(2000)
    expect(byTestId("home-savings-balance")!.textContent).not.toBe(first)
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/earn")
    await press("Move to Main")
    await settle()
    expect(dialog()?.textContent).toContain("FromSavings")
    expect(byTestId<HTMLButtonElement>("earn-exit-confirm")!.disabled).toBe(false)
    await click("earn-exit-confirm")
    await land()
    await advance(4500)
    await press("Select account")
    await press("Main account")
    const incoming = byTestId("account-savings-activity")!.querySelector('[data-direction="in"]')!
    expect(incoming.textContent).toContain("Savings → Account")
    expect(incoming.textContent).toContain("+$98.90")
    expect(incoming.getAttribute("data-pending")).toBe("false")
    expect(byTestId("account-balance")?.textContent).toBe("$1250.02")
  })
  it("keeps Account's Savings transfer pending until settlement", async () => {
    await render(HOME, FAST, true)
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Move",
    )!
    await act(async () => button.click())
    await settle()
    await type("100")
    await settle()
    await click("earn-stake-confirm")
    const activity = () => byTestId("account-savings-activity")!
    expect(activity().textContent).toContain("−$100.00")
    expect(activity().querySelector('[data-direction="out"]')?.getAttribute("data-pending")).toBe(
      "true",
    )
    await sent()
    await land()
    expect(activity().querySelector('[data-direction="out"]')?.getAttribute("data-pending")).toBe(
      "false",
    )
    expect(activity().querySelectorAll(".ww-earn-row")).toHaveLength(1)
  })
})
