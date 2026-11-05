import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { liveBalances } from "../../support/balances"
import { openTestSession } from "../../support/session"

const ONE = 10n ** 18n
const state = vi.hoisted(() => ({
  position: {
    shares: 100n * 10n ** 18n,
    value: 105n * 10n ** 18n,
    sharePrice: 105n * 10n ** 16n,
    apy: 0.055,
    readAt: 1,
  } as {
    shares: bigint
    value: bigint
    sharePrice: bigint
    apy?: number
    readAt: number
  } | null,
  quote: vi.fn(),
  quoteOnTop: vi.fn(),
  move: vi.fn(),
  balance: 50n * 10n ** 18n,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  SHARE: 10n ** 18n,
  savingsPaybackYears: (net: bigint, fee: bigint, apy: number) =>
    fee <= 0n
      ? 0
      : net <= 0n || !(apy > 0)
      ? Infinity
      : Math.log1p(Number(fee) / Number(net)) / Math.log1p(apy),
  normalizeAmountInput: (v: string) => v,
  tokenAmount: (v: string) => v,
  AMOUNT_MAX_DECIMALS: 2,
  decimalPlaces: (v: string) => (v.split(".")[1] ?? "").length,
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
  isDecimalAmount: (v: string) => /^\d+(\.\d+)?$/.test(v),
  isSafeAmountNumber: () => true,
}))
vi.mock("@obsidion/passkey-web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/passkey-web")>()),
  isPasskeyCancelled: () => false,
}))
// A small per-burn maximum and Main's dollar limit, so both are reachable in a test.
const limits = vi.hoisted(() => ({ cap: 10n ** 30n, dollars: 10n ** 30n }))
vi.mock("../../../src/features/token/useTxAmountCap", () => ({ useTxAmountCap: () => limits.cap }))
// One mover for every render, as the hook's memoized callbacks are.
const mover = vi.hoisted(() => ({
  targets: [{ featureId: "fea-vault-test", exitOnly: false }],
  selected: "fea-vault-test",
  get position() {
    return state.position
  },
  quote: state.quote,
  quoteOnTop: state.quoteOnTop,
  move: state.move,
  native: false,
  quoteToL1: vi.fn(),
  moveToL1: vi.fn(),
}))
type UseMover = typeof import("../../../src/features/moves/mover").useMover
// A test that sets `real.hook` reads its holdings through the real hook.
const real = vi.hoisted(() => ({
  hook: undefined as UseMover | undefined,
  useMover: (...args: Parameters<UseMover>) => (real.hook ? real.hook(...args) : mover),
}))
vi.mock("../../../src/features/moves/mover", () => ({ useMover: real.useMover })) // slice-check-ignore: unmigrated sheet
vi.mock("../../../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../../../src/features/limits/withdrawalLimit", () => ({
  withdrawalLimitProblem: (debit: bigint) => (debit > limits.dollars ? "public" : undefined),
  sharesBurnLimitProblem: (shares: bigint, cap?: bigint) =>
    cap !== undefined && shares > cap ? "protocol" : undefined,
  sharesBurnMax: (shares: bigint, cap?: bigint) =>
    cap !== undefined && shares > cap ? cap : shares,
  withdrawalMaxAtomic: (balance: bigint) => (balance > limits.dollars ? limits.dollars : balance),
}))
vi.mock("../../../src/features/limits/publicLimit", () => ({
  usdFigureGrouped: (display: string) => `$${Number(display).toFixed(2)}`,
  LimitNotice: ({
    problem,
    maximum,
    onUseMaximum,
  }: {
    problem: string
    maximum?: string
    onUseMaximum?: () => void
  }) => (
    <div data-testid="limit-notice">
      {problem === "protocol" ? "Over the network's maximum per withdrawal" : "Over the limit"}
      {onUseMaximum && <button onClick={onUseMaximum}>{`Use maximum (${maximum})`}</button>}
    </div>
  ),
}))
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  Spinner: () => <span data-testid="spinner" />,
  GradientText: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))
vi.mock("../../../src/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
}))
const provingOutcome = vi.hoisted(() =>
  vi.fn((_flow: string) => ({
    start: vi.fn(),
    updateStage: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn(),
  })),
)
vi.mock("../../../src/ui/hooks", () => ({
  useProvingOutcome: provingOutcome,
}))
vi.mock("../../../src/features/operations/operations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/operations/operations")>()),
  useBusyLabel: () => "Busy",
}))
const handOff = vi.hoisted(() => vi.fn())
vi.mock("../../../src/features/operations/OperationHandOff", () => ({
  OperationHandOff: (props: { until?: string }) => {
    handOff(props)
    return <div>Working</div>
  },
}))
vi.mock("../../../src/features/provingGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/provingGate")>()),
  useUserFlowActive: () => false,
}))
vi.mock("../../../src/features/allowance/SponsoredActionNotice", () => ({
  SponsoredActionNotice: () => null,
  useSponsoredActionBlock: () => undefined,
}))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
import {
  MoveFundsSheet,
  sharesFor,
} from "../../../src/features/moves/MoveFundsSheet/MoveFundsSheet"
import moveCopy from "../../../src/features/moves/MoveFundsSheet/MoveFundsSheet.copy"
import type { MoveProduct } from "../../../src/features/moves/moveProduct"
import { investMoves } from "../../../src/features/invest/investMoves"
import { savingsMoves } from "../../../src/features/savings/savingsMoves"
import savingsCopy from "../../../src/features/savings/savingsMoves.copy"
import { memoryStore } from "@obsidion/front-core"
import type {
  HoldingsRegistry,
  HoldingValue,
  SpotHolding,
  YieldHolding,
} from "@obsidion/front-core/holdings"
import { fireEvent } from "../../../src/lib/analytics"
import { showReportableError } from "../../../src/errors/errorModal"

const sheet = (direction: "in" | "out", product: MoveProduct = savingsMoves) => (
  <MoveFundsSheet product={product} direction={direction} onClose={() => {}} />
)

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  openTestSession({ balances: liveBalances(() => ({ main: state.balance, live: true })) })
  state.position = {
    shares: 100n * 10n ** 18n,
    value: 105n * 10n ** 18n,
    sharePrice: 105n * 10n ** 16n,
    apy: 0.055,
    readAt: 1,
  }
  state.balance = 50n * 10n ** 18n
  limits.cap = 10n ** 30n
  limits.dollars = 10n ** 30n
  handOff.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.useFakeTimers()
  state.quote.mockReset()
  state.quoteOnTop.mockReset()
  state.move.mockReset()
  state.quoteOnTop.mockImplementation(async (amount: bigint) => ({
    direction: "in",
    amount: amount + 2n * ONE,
    value: amount + 2n * ONE,
    net: amount,
    fee: 2n * ONE,
  }))
  state.quote.mockImplementation(async (direction: string, amount: bigint) => ({
    direction,
    amount,
    value: direction === "in" ? amount : (amount * 105n) / 100n,
    net: (direction === "in" ? amount : (amount * 105n) / 100n) - 2n * ONE,
    fee: 2n * ONE,
  }))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Amount to move"]')!
const type = (value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input(), value)
    input().dispatchEvent(new Event("input", { bubbles: true }))
  })
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!
const termsBox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')
const accept = () => act(() => termsBox()!.click())
// The debounce, then the quote and the quote of the way back, each a tick of microtasks.
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
  })

describe("MoveFundsSheet", () => {
  it("puts a move in's fee on top: Savings lands the typed DAI, Main burns that plus the fee", async () => {
    act(() => root.render(sheet("in")))
    expect(host.textContent).toContain("Add to Savings")
    expect(host.textContent).toContain("Available: $50.00")
    expect(button("Review").disabled).toBe(true)
    type("10")
    await settle()
    // The typed amount lands; the burn is that much more.
    expect(state.quoteOnTop).toHaveBeenCalledWith(10n * ONE)
    expect(host.textContent).toContain("L1 fee$2.00")
    expect(host.textContent).toContain("Main Account pays$12.00")
    expect(host.textContent).not.toContain("receives")
    act(() => button("Review").click())
    expect(host.textContent).toContain("Confirm move")
    expect(host.textContent).toContain("Amount$10.00")
    expect(host.textContent).toContain("Main Account pays$12.00")
    accept()
    await act(async () => button("Confirm move").click())
    expect(state.move).toHaveBeenCalledWith("in", 12n * ONE)
  })

  it("stops a move in whose fee on top would overspend, and says so with the total", async () => {
    state.balance = 11n * ONE
    act(() => root.render(sheet("in")))
    type("10")
    await settle()
    expect(host.textContent).toContain("Balance not enough for the amount plus the fee ($12.00)")
    expect(button("Review").disabled).toBe(true)
  })

  it("applies Main's withdrawal limit to the amount plus the fee", async () => {
    limits.dollars = 11n * ONE
    act(() => root.render(sheet("in")))
    type("10")
    await settle()
    expect(host.querySelector('[data-testid="limit-notice"]')?.textContent).toContain(
      "Over the limit",
    )
    expect(button("Review").disabled).toBe(true)
  })

  it("takes the fee off a MAX move in, since nothing is left to put it on top", async () => {
    act(() => root.render(sheet("in")))
    act(() => button("MAX").click())
    await settle()
    expect(state.quote).toHaveBeenCalledWith("in", 50n * ONE)
    expect(state.quoteOnTop).not.toHaveBeenCalled()
    expect(host.textContent).toContain("Savings receives≈ $48.00")
    expect(host.textContent).not.toContain("pays")
  })

  it("moves out in shares worth the typed dollars, and every share for MAX", async () => {
    // A position worth $714.287899…: MAX shows the cents, rounded down, and takes every share.
    state.position = {
      shares: 700n * ONE,
      value: 714287899390558444472n,
      sharePrice: 714287899390558444472n / 700n,
      apy: 0.055,
      readAt: 1,
    }
    act(() => root.render(sheet("out")))
    expect(host.textContent).toContain("Move to Main Account")
    expect(host.textContent).toContain("Available: $714.28")
    act(() => button("MAX").click())
    await settle()
    expect(input().value).toBe("714.28")
    expect(host.textContent).toContain("$714.28")
    expect(host.textContent).not.toContain("Use up to 2 decimal places")
    expect(state.quote).toHaveBeenLastCalledWith("out", 700n * ONE)
    expect(button("Review").disabled).toBe(false)
    // An edited amount takes the shares its dollars are worth.
    type("21")
    await settle()
    expect(state.quote).toHaveBeenLastCalledWith(
      "out",
      (21n * ONE * 700n * ONE) / 714287899390558444472n,
    )
  })

  it("keeps the review on screen when a position refresh re-quotes it and the quote fails", async () => {
    act(() => root.render(sheet("out")))
    type("21")
    await settle()
    act(() => button("Review").click())
    expect(host.textContent).toContain("Confirm move")
    state.position = { ...state.position!, value: 106n * ONE }
    state.quote.mockRejectedValue(new Error("rpc down"))
    act(() => root.render(sheet("out")))
    await settle()
    expect(button("Confirm move").disabled).toBe(true)
    expect(host.querySelector(".ww-pay__error")).not.toBeNull()
    expect(host.textContent).toContain("From")
  })

  it("stops a move out at the network's maximum per burn, and MAX takes no more shares than that", async () => {
    limits.cap = 50n * ONE
    act(() => root.render(sheet("out")))
    // $105 is 100 shares: over the 50-share maximum.
    type("105")
    await settle()
    expect(host.querySelector('[data-testid="limit-notice"]')?.textContent).toContain(
      "Over the network's maximum per withdrawal",
    )
    expect(button("Review").disabled).toBe(true)
    // MAX: the 50 shares' worth, $52.50.
    act(() => button("Use maximum ($52.50)").click())
    await settle()
    expect(input().value).toBe("52.5")
    expect(state.quote).toHaveBeenLastCalledWith("out", 50n * ONE)
    expect(host.querySelector('[data-testid="limit-notice"]')).toBeNull()
    expect(button("Review").disabled).toBe(false)
  })

  it("stops a move in's MAX at Main's withdrawal limit, so the move can go ahead", async () => {
    limits.dollars = 20n * ONE
    act(() => root.render(sheet("in")))
    act(() => button("MAX").click())
    await settle()
    expect(input().value).toBe("20")
    expect(state.quote).toHaveBeenCalledWith("in", 20n * ONE)
    expect(host.querySelector('[data-testid="limit-notice"]')).toBeNull()
    expect(button("Review").disabled).toBe(false)
  })

  it("applies Main's withdrawal limit to a move in, not to a move out", async () => {
    limits.dollars = 20n * ONE
    act(() => root.render(sheet("in")))
    type("30")
    await settle()
    expect(host.querySelector('[data-testid="limit-notice"]')?.textContent).toContain(
      "Over the limit",
    )
    expect(button("Review").disabled).toBe(true)
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Swap direction"]')!.click())
    await settle()
    expect(host.querySelector('[data-testid="limit-notice"]')).toBeNull()
    expect(button("Review").disabled).toBe(false)
  })

  it("moves in the whole DAI balance for MAX, past the cent the field shows", async () => {
    state.balance = 50n * ONE + (129999n * ONE) / 1_000_000n
    act(() => root.render(sheet("in")))
    act(() => button("MAX").click())
    await settle()
    expect(input().value).toBe("50.12")
    // The way back is quoted after it, so this is not the last call.
    expect(state.quote).toHaveBeenCalledWith("in", state.balance)
    act(() => button("Review").click())
    accept()
    await act(async () => button("Confirm move").click())
    expect(state.move).toHaveBeenCalledWith("in", state.balance)
  })

  it("refuses more than the balance and swaps direction in place", async () => {
    act(() => root.render(sheet("in")))
    type("60")
    await settle()
    expect(host.textContent).toContain("Balance not enough")
    expect(state.quote).not.toHaveBeenCalled()
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Swap direction"]')!.click())
    await settle()
    expect(host.textContent).toContain("Available: $105.00")
    expect(state.quote).toHaveBeenCalledWith("out", expect.any(BigInt))
  })

  it("says what fee an amount cannot cover", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const fee = { data: { fee: "$3.00" } }
    state.quote.mockRejectedValue(new WalletError("move.tipsExceedAmount", undefined, fee))
    act(() => root.render(sheet("out")))
    type("2")
    await settle()
    expect(host.textContent).toContain("does not cover the L1 fee ($3.00)")
    expect(button("Review").disabled).toBe(true)
  })
})

describe("sharesFor", () => {
  it("prices dollars in shares at the position's rate, capping at every share", () => {
    const position = { shares: 100n, value: 105n }
    expect(sharesFor(position, 21n)).toBe(20n)
    expect(sharesFor(position, 105n)).toBe(100n)
    expect(sharesFor(position, 200n)).toBe(100n)
    expect(sharesFor({ shares: 0n, value: 0n }, 5n)).toBe(0n)
  })
})

describe("MoveFundsSheet, the fee to move in", () => {
  const PAYBACK =
    /At 5\.5% APY it takes about (\d+ \w+) to earn back the \$2\.00 fee to move to savings\./
  it("warns when a move in takes over a year to earn back its fee", async () => {
    // A $2 fee on top: $10 in lands $10, which earns $2 back in about three years at 5.5%.
    act(() => root.render(sheet("in")))
    type("10")
    await settle()
    expect(state.quote).not.toHaveBeenCalledWith("out", expect.anything())
    const warning = host.querySelector(".ww-withdraw__warning")
    expect(warning?.textContent).toContain(
      "At 5.5% APY it takes about 3 years to earn back the $2.00 fee to move to savings.",
    )
    expect(host.textContent).toContain("Current APY 5.5%.")
    expect(host.textContent).not.toContain("variable")
    expect(button("Review").disabled).toBe(false)
  })

  it("notes the payback plainly for a move that earns its fees back within a year", async () => {
    state.balance = 10_000n * ONE
    act(() => root.render(sheet("in")))
    type("5000")
    await settle()
    expect(host.textContent).toContain("Main Account pays$5,002.00")
    expect(host.querySelector(".ww-withdraw__warning")).toBeNull()
    const notes = [...host.querySelectorAll(".ww-sheet__note")].map((n) => n.textContent)
    const line = notes.find((text) => PAYBACK.test(text ?? ""))
    expect(line).toMatch(/about \d+ days/)
  })

  it("says nothing without a rate, and nothing on a move to Main", async () => {
    state.position = { ...state.position!, apy: undefined }
    act(() => root.render(sheet("in")))
    type("10")
    await settle()
    expect(host.textContent).not.toContain("to earn back")
    state.position = { ...state.position!, apy: 0.055 }
    // The sheet owns its direction once mounted: a fresh mount for the move out.
    act(() => root.render(<div />))
    act(() => root.render(sheet("out")))
    type("10")
    await settle()
    expect(host.textContent).not.toContain("to earn back")
  })
})

describe("MoveFundsSheet, notes", () => {
  it("shows the current rate on a move in, and only there", async () => {
    act(() => root.render(sheet("in")))
    expect(host.textContent).toContain("Current APY 5.5%.")
    expect(host.textContent).not.toContain("variable")
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Swap direction"]')!.click())
    expect(host.textContent).not.toContain("Current APY")
    state.position = { ...state.position!, apy: undefined }
    act(() => root.render(<div />))
    act(() => root.render(sheet("in")))
    expect(host.textContent).toContain("Rate unavailable")
  })

  it("shows the fee loading while a quote is in flight, and holds Review until it lands", async () => {
    act(() => root.render(sheet("in")))
    expect(host.textContent).toContain("L1 fee$--")
    expect(host.querySelector('[data-testid="spinner"]')).toBeNull()
    type("10")
    expect(host.textContent).toContain("Getting fee…")
    expect(host.querySelector('[data-testid="spinner"]')).not.toBeNull()
    expect(host.textContent).not.toContain("$--")
    expect(button("Review").disabled).toBe(true)
    await settle()
    expect(host.textContent).not.toContain("Getting fee…")
    expect(host.querySelector('[data-testid="spinner"]')).toBeNull()
    expect(host.textContent).toContain("L1 fee$2.00")
    expect(button("Review").disabled).toBe(false)
  })
})

describe("MoveFundsSheet, confirm step", () => {
  const review = async () => {
    act(() => root.render(sheet("in")))
    type("10")
    await settle()
    act(() => button("Review").click())
  }

  it("states the usual time a move takes", async () => {
    await review()
    expect(host.textContent).toContain("Estimated timeUsually about 40 min")
    expect(host.textContent).toContain(moveCopy.keepOpen)
  })

  it("holds Confirm on a move in until the terms are accepted, and links them", async () => {
    await review()
    expect(host.textContent).toContain("Confirm you have read and accept the terms")
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')]
    expect(links.map((a) => a.href)).toEqual(["https://docs.zk.money/terms"])
    expect(links.every((a) => a.target === "_blank")).toBe(true)
    expect(button("Confirm move").disabled).toBe(true)
    await act(async () => button("Confirm move").click())
    expect(state.move).not.toHaveBeenCalled()
    accept()
    expect(button("Confirm move").disabled).toBe(false)
    act(() => termsBox()!.click())
    expect(button("Confirm move").disabled).toBe(true)
  })

  it("forgets the acceptance when the sheet is closed and opened again", async () => {
    await review()
    accept()
    expect(button("Confirm move").disabled).toBe(false)
    act(() => root.unmount())
    root = createRoot(host)
    await review()
    expect(termsBox()!.checked).toBe(false)
    expect(button("Confirm move").disabled).toBe(true)
  })

  it("asks nothing of a move out: the funds are the user's own, coming back", async () => {
    act(() => root.render(sheet("out")))
    type("21")
    await settle()
    act(() => button("Review").click())
    expect(host.textContent).toContain("Confirm move")
    expect(termsBox()).toBeNull()
    expect(host.textContent).not.toContain("accept the terms")
    expect(button("Confirm move").disabled).toBe(false)
  })

  it("hands the sheet off once confirmed; the proof carries on under the bell", async () => {
    state.move.mockReturnValue(new Promise(() => {}))
    await review()
    accept()
    await act(async () => button("Confirm move").click())
    expect(host.textContent).toContain("Working")
    // The sheet hands off once the ceremony is done; the proof and the send carry on under the bell.
    expect(handOff).toHaveBeenCalled()
    expect(handOff.mock.lastCall?.[0]).not.toHaveProperty("until")
  })
})

describe("MoveFundsSheet, as Invest", () => {
  const WETH = "fea-multistep-weth"
  const riskText = "Its price moves with ETH's."
  const service = {
    list: () => [{ featureId: WETH, availability: "ready" }],
    quote: vi.fn(),
    add: vi.fn(),
  }
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("../../../src/features/moves/mover")>(
      "../../../src/features/moves/mover",
    )
    real.hook = actual.useMover
    service.quote.mockImplementation(async (_id: string, direction: string, amount: bigint) => ({
      direction,
      amount: amount + ONE,
      expectedOut: amount / 2000n,
      conversionFee: 0n,
    }))
    service.add.mockRejectedValue(new Error("relayer down"))
    const ether: HoldingValue = {
      featureId: WETH,
      kind: "spot",
      name: "Ether",
      exitOnly: false,
      shares: 0n,
      usd: 0n,
      symbol: "ETH",
      figure: {
        sharePrice: ONE,
        shareDecimals: 18,
        asset: { symbol: "WETH", decimals: 18 },
        usdPerAsset: 2000n * ONE,
        native: true,
        readAt: 1,
      },
    }
    const registry = {
      holdings: [{ featureId: WETH, held: { portal: "0x01" }, display: { riskText } }],
      errors: [],
    } as unknown as HoldingsRegistry<SpotHolding>
    openTestSession({
      balances: liveBalances(() => ({ main: state.balance, live: true })),
      holdings: {
        yield: memoryStore<HoldingsRegistry<YieldHolding> | undefined>(undefined).readonly,
        spot: memoryStore<HoldingsRegistry<SpotHolding> | undefined>(registry).readonly,
      },
      spotValues: memoryStore([ether]).readonly,
      movesService: service,
    })
  })
  afterEach(() => {
    real.hook = undefined
  })

  it("moves into a spot holding in Invest's words, and reports under the invest flow", async () => {
    act(() => root.render(sheet("in", investMoves)))
    const words = investMoves.copy
    expect(host.textContent).toContain(words.title.in)
    expect(host.textContent).toContain(words.account)
    expect(host.textContent).not.toContain(savingsCopy.rate.unavailable)
    expect(provingOutcome).toHaveBeenLastCalledWith("invest")
    type("10")
    await settle()
    expect(service.quote).toHaveBeenCalledWith(WETH, "in", 10n * ONE, { tipsOnTop: true })
    act(() => button("Review").click())
    expect(host.textContent).toContain(words.governedBy)
    expect(host.textContent).toContain(riskText)
    accept()
    await act(async () => button("Confirm move").click())
    expect(service.add).toHaveBeenCalledWith(WETH, 11n * ONE)
    expect(fireEvent).toHaveBeenCalledWith("action_failed", { action: "invest:move", code: "x" })
    expect(showReportableError).toHaveBeenCalledWith(expect.any(Error), "invest:move")
  })
})
