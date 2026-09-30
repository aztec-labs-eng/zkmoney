/**
 * The Earn page over the port: mounted under `EarnServiceProvider` with the instant mock rail, so
 * every figure and row on screen comes through `EarnService` and nothing here reads a ledger or
 * browser storage. Home is `useBalance().walletBalance` verbatim and never moves; the mock says so
 * on the page. Fake timers drive the mock's `setTimeout(0)` chain: a confirmed move is on the rail
 * until the clock advances, then landed.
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
  EarnPreferencesStore,
  EarnServiceProvider,
  createMockEarnService,
  type EarnMockProfile,
  type MockEarnService,
} from "@obsidion/front-core"
import { showReportableError } from "../src/errors/errorModal"
import { EarnScreen } from "../src/features/earn/EarnScreen"
import { fireEvent } from "../src/lib/analytics"

const WAD = 10n ** 18n
/** $1,250.02 in DAI base units: the Home figure the mock's stake quote reads. */
const HOME = 1250_02n * 10n ** 16n
const NOW = new Date("2026-09-29T11:58:00Z")
const INSTANT: EarnMockProfile = { speed: "instant", scripts: new Set() }

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("EarnScreen", () => {
  let host: HTMLDivElement
  let root: Root | undefined
  let service: MockEarnService

  const text = () => host.textContent ?? ""
  const byTestId = <T extends HTMLElement>(id: string) =>
    host.querySelector<T>(`[data-testid="${id}"]`)
  const balance = () => byTestId("earn-balance")?.textContent
  const dialog = () => host.querySelector<HTMLDialogElement>('[role="dialog"]')
  const rows = () => [...host.querySelectorAll<HTMLElement>(".ww-earn-row")]
  const pendingRows = () => rows().filter((row) => row.dataset.pending !== undefined)
  const rungs = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLLIElement>(".ww-earn-row__ladder li")].map((li) => li.textContent)
  const centsSwitch = () =>
    host.querySelector<HTMLButtonElement>('section[aria-label="Earn balance"] [role="switch"]')

  const click = (testId: string) => {
    const target = byTestId<HTMLButtonElement>(testId)
    if (!target) throw new Error(`no [data-testid="${testId}"]`)
    return act(async () => target.click())
  }
  /** The sheet's amount field: the one input a sheet has, the chips being buttons. */
  const type = (value: string) => {
    const input = dialog()?.querySelector<HTMLInputElement>("input")
    if (!input) throw new Error("no amount field in the open sheet")
    return act(async () => typeInto(input, value))
  }
  /**
   * Lets the async quote and the mock's reads land. Called only while nothing is on the rail: the
   * instant profile lands every pending move on any advance.
   */
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
  /** Runs the instant profile's `setTimeout(0)` chain: every move on the rail lands. */
  const land = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })

  /** Mounts the page over a fresh instant mock whose stake quote reads `home` as the Home figure. */
  const render = async (home = HOME) => {
    if (root) await act(async () => root!.unmount())
    state.walletBalance = formatUnits(home, 18)
    service = createMockEarnService(new InMemoryStorageAdapter(), {
      profile: INSTANT,
      homeBalanceAtomic: () => home,
    })
    root = createRoot(host)
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <EarnServiceProvider service={service}>
            <EarnScreen />
          </EarnServiceProvider>
        </MemoryRouter>,
      ),
    )
    await settle()
  }

  /** The sheet's default $1,000, confirmed and landed: the page's funded state. */
  const addThousand = async () => {
    await click("earn-add-funds")
    await settle()
    await click("earn-stake-confirm")
    await land()
    expect(balance()).toMatch(/^\$999\.45/)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.mocked(fireEvent).mockClear()
    vi.mocked(showReportableError).mockClear()
    // The composition root primes the store; here the test is the root.
    EarnPreferencesStore.get(new InMemoryStorageAdapter())
    host = document.createElement("div")
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = undefined
    host.remove()
    EarnPreferencesStore.resetForTests()
    vi.useRealTimers()
  })

  it("starts empty: no balance, the preview, Home verbatim and the rail named", async () => {
    await render()
    expect(balance()).toBe("$0.00")
    expect(text()).toContain("What $1,000 earns at 5.5% APY")
    expect(text()).toContain("No transactions yet")
    expect(text()).toContain("Home balance · $1,250.02")
    expect(text()).toContain("doesn't change on the mock rail")
    expect(text()).toContain("Mock rail")
    expect(rows()).toEqual([])
    expect(byTestId<HTMLButtonElement>("earn-add-funds")?.disabled).toBe(false)
    expect(byTestId<HTMLButtonElement>("earn-withdraw")?.disabled).toBe(true)
    expect(vi.mocked(fireEvent).mock.calls.map(([event]) => event)).toContain("earn_opened")
  })

  it("adds funds through the sheet: a move on the rail, then a landed row and a funded balance", async () => {
    await render()
    await click("earn-add-funds")
    expect(dialog()?.getAttribute("aria-label")).toBe("Add funds to Earn")
    await settle()
    const sheet = dialog()?.textContent ?? ""
    expect(sheet).toContain("Leaving Home fee")
    expect(sheet).toContain("Entering Earn fee")
    expect(sheet).toMatch(/You'll add\s*≈?\s*\$999\.45/)
    expect(sheet).toContain("Takes")
    const confirm = byTestId<HTMLButtonElement>("earn-stake-confirm")
    expect(confirm?.textContent).toBe("Add $1,000 to Earn")
    expect(confirm?.disabled).toBe(false)

    await click("earn-stake-confirm")
    // The sheet left through the hand-off. The amount has left Home and is not yet in Earn, so
    // neither headline moves: the move is its own line.
    expect(dialog()).toBeNull()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(pendingRows()).toHaveLength(1)
    const row = pendingRows()[0]
    expect(row.textContent).toContain("Balance transfer")
    expect(row.textContent).toContain("Home → Earn")
    expect(row.textContent).toContain("+$1,000.00")
    expect(rungs(row).at(-1)).toBe("Added to Earn")
    expect(text()).toContain("On the way to Earn · $1,000.00")
    expect(balance()).toBe("$0.00")
    expect(text()).toContain("Home balance · $1,250.02")
    expect(text()).not.toContain("No transactions yet")

    await land()
    expect(rows()).toHaveLength(1)
    expect(rows()[0].dataset.phase).toBe("claimed")
    expect(rows()[0].dataset.pending).toBeUndefined()
    expect(rungs(rows()[0])).toEqual([])
    expect(text()).not.toContain("On the way to Earn")
    expect(balance()).toMatch(/^\$999\.45/)
    expect(text()).toContain("Home balance · $1,250.02")
    expect(byTestId<HTMLButtonElement>("earn-withdraw")?.disabled).toBe(false)
  })

  it("refuses a stake Home cannot cover, and one over the per-move limit", async () => {
    await render()
    await click("earn-add-funds")
    await type("5000")
    await settle()
    expect(dialog()?.textContent).toContain("Home balance not enough")
    expect(byTestId("earn-stake-confirm")?.textContent).toBe("Add $5,000 to Earn")
    expect(byTestId<HTMLButtonElement>("earn-stake-confirm")?.disabled).toBe(true)

    // Home covers it; the $2,500 public limit does not.
    await render(10_000n * WAD)
    expect(text()).toContain("Home balance · $10,000.00")
    await click("earn-add-funds")
    await type("2600")
    await settle()
    expect(dialog()?.textContent).toContain("Over the $2,500 limit")
    expect(dialog()?.textContent).not.toContain("Home balance not enough")
    expect(byTestId<HTMLButtonElement>("earn-stake-confirm")?.disabled).toBe(true)
  })

  it("withdraws to Home through the sheet, with the growth line and the shares named", async () => {
    await render()
    await addThousand()
    await click("earn-withdraw")
    expect(dialog()?.getAttribute("aria-label")).toBe("Withdraw to Home")
    await settle()
    const sheet = dialog()?.textContent ?? ""
    expect(sheet).toContain("Growth since you added funds")
    expect(sheet).toContain("zk-sUSDS")
    expect(byTestId<HTMLButtonElement>("earn-exit-confirm")?.disabled).toBe(false)

    await click("earn-exit-confirm")
    expect(dialog()).toBeNull()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(pendingRows()).toHaveLength(1)
    expect(pendingRows()[0].textContent).toContain("Earn → Home")
    expect(rungs(pendingRows()[0]).at(-1)).toBe("Back in Home")
    // The exit above the landed stake.
    expect(rows().map((row) => row.dataset.phase === "claimed")).toEqual([false, true])

    await land()
    expect(rows().map((row) => row.dataset.phase)).toEqual(["claimed", "claimed"])
    expect(pendingRows()).toEqual([])
    expect(balance()).toBe("$0.00")
    expect(byTestId<HTMLButtonElement>("earn-withdraw")?.disabled).toBe(true)
    expect(text()).toContain("Home balance · $1,250.02")
  })

  it("offers Include cents switched off and disabled, marked coming soon", async () => {
    await render()
    expect(service.capabilities.centsSweep).toBe(false)
    const toggle = centsSwitch()
    expect(toggle?.disabled).toBe(true)
    expect(toggle?.getAttribute("aria-checked")).toBe("false")
    const label = toggle?.closest("label")?.textContent ?? ""
    expect(label).toContain("Include cents")
    expect(label).toContain("Coming soon")
  })

  it("keeps Home off the port: the snapshot carries no Home debit", async () => {
    await render()
    expect(service.capabilities.movesFunds).toBe(false)
    expect(service.getSnapshot()).not.toHaveProperty("homeDebitAtomic")
    await addThousand()
    expect(service.getSnapshot()).not.toHaveProperty("homeDebitAtomic")
    expect(service.getSnapshot().position?.sharesAtomic).toBeGreaterThan(0n)
    expect(text()).toContain("Home balance · $1,250.02")
  })
})
