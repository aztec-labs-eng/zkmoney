import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  move: vi.fn(),
  balance: 50n * 10n ** 18n,
}))
vi.mock("@obsidion/front-core", () => ({
  SavingsFeeError: class SavingsFeeError extends Error {
    constructor(readonly fee: bigint) {
      super("fee")
    }
  },
  useSavings: () => ({ position: state.position, quote: state.quote, move: state.move }),
  SHARE: 10n ** 18n,
  savingsPaybackYears: (net: bigint, fee: bigint, apy: number) =>
    fee <= 0n
      ? 0
      : net <= 0n || !(apy > 0)
      ? Infinity
      : Math.log1p(Number(fee) / Number(net)) / Math.log1p(apy),
  useBalance: () => ({ walletAsset: { balanceAtomic: state.balance }, assetsLoaded: true }),
  normalizeAmountInput: (v: string) => v,
  tokenAmount: (v: string) => v,
  AMOUNT_MAX_DECIMALS: 2,
  decimalPlaces: (v: string) => (v.split(".")[1] ?? "").length,
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
  isDecimalAmount: (v: string) => /^\d+(\.\d+)?$/.test(v),
  isSafeAmountNumber: () => true,
}))
vi.mock("@obsidion/passkey-web", () => ({ isPasskeyCancelled: () => false }))
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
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
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
}))
vi.mock("../src/ui/hooks", () => ({
  useProvingOutcome: () => ({
    start: vi.fn(),
    updateStage: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn(),
  }),
}))
vi.mock("../src/features/operations/operations", () => ({ useBusyLabel: () => "Busy" }))
vi.mock("../src/features/operations/OperationHandOff", () => ({
  OperationHandOff: () => <div>Working</div>,
}))
vi.mock("../src/features/provingGate", () => ({ useUserFlowActive: () => false }))
vi.mock("../src/features/allowance/SponsoredActionNotice", () => ({
  SponsoredActionNotice: () => null,
  useSponsoredActionBlock: () => undefined,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
import { MoveFundsSheet, sharesFor } from "../src/features/savings/MoveFundsSheet"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.position = {
    shares: 100n * 10n ** 18n,
    value: 105n * 10n ** 18n,
    sharePrice: 105n * 10n ** 16n,
    apy: 0.055,
    readAt: 1,
  }
  state.balance = 50n * 10n ** 18n
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.useFakeTimers()
  state.quote.mockReset()
  state.move.mockReset()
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
// The debounce, then the quote and the quote of the way back, each a tick of microtasks.
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
  })

describe("MoveFundsSheet", () => {
  it("quotes a move in off the typed DAI and confirms the burn of that amount", async () => {
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
    expect(host.textContent).toContain("Add funds to Savings")
    expect(host.textContent).toContain("Available: $50.00")
    expect(button("Review").disabled).toBe(true)
    type("10")
    await settle()
    expect(state.quote).toHaveBeenCalledWith("in", 10n * ONE)
    expect(host.textContent).toContain("L1 fee$2.00")
    expect(host.textContent).toContain("Savings receives≈ $8.00")
    act(() => button("Review").click())
    expect(host.textContent).toContain("Confirm move")
    await act(async () => button("Confirm move").click())
    expect(state.move).toHaveBeenCalledWith("in", 10n * ONE, expect.any(Function))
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
    act(() => root.render(<MoveFundsSheet direction="out" onClose={() => {}} />))
    expect(host.textContent).toContain("Move to Main")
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

  it("moves in the whole DAI balance for MAX, past the cent the field shows", async () => {
    state.balance = 50n * ONE + (129999n * ONE) / 1_000_000n
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
    act(() => button("MAX").click())
    await settle()
    expect(input().value).toBe("50.12")
    // The way back is quoted after it, so this is not the last call.
    expect(state.quote).toHaveBeenCalledWith("in", state.balance)
    act(() => button("Review").click())
    await act(async () => button("Confirm move").click())
    expect(state.move).toHaveBeenCalledWith("in", state.balance, expect.any(Function))
  })

  it("refuses more than the balance and swaps direction in place", async () => {
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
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
    const { SavingsFeeError } = await import("@obsidion/front-core")
    state.quote.mockRejectedValue(new SavingsFeeError(3n * ONE))
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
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

describe("MoveFundsSheet, fees there and back", () => {
  const PAYBACK =
    /At 5\.5% APY it takes about (\d+ \w+) to earn back the \$4\.00 in fees to move to savings and back\./
  it("warns when a move in takes over a year to earn back its fees there and back", async () => {
    // Fees of $2 each way: $10 in lands $8, which earns $4 back in about eight years at 5.5%.
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
    type("10")
    await settle()
    const back = (8n * ONE * ONE) / (105n * 10n ** 16n)
    expect(state.quote).toHaveBeenCalledWith("out", back)
    const warning = host.querySelector(".ww-withdraw__warning")
    expect(warning?.textContent).toContain(
      "At 5.5% APY it takes about 8 years to earn back the $4.00 in fees to move to savings and back.",
    )
    expect(host.textContent).not.toContain("Small move")
    expect(host.textContent).toContain("Earns 5.5% APY. Move between vaults at any time.")
    expect(button("Review").disabled).toBe(false)
  })

  it("notes the payback plainly for a move that earns its fees back within a year", async () => {
    state.balance = 10_000n * ONE
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
    type("5000")
    await settle()
    expect(host.textContent).toContain("Savings receives≈ $4,998.00")
    expect(host.querySelector(".ww-withdraw__warning")).toBeNull()
    const notes = [...host.querySelectorAll(".ww-sheet__note")].map((n) => n.textContent)
    const line = notes.find((text) => PAYBACK.test(text ?? ""))
    expect(line).toMatch(/about \d+ days/)
  })

  it("says nothing without a rate, and nothing on a move to Main", async () => {
    state.position = { ...state.position!, apy: undefined }
    act(() => root.render(<MoveFundsSheet direction="in" onClose={() => {}} />))
    type("10")
    await settle()
    expect(host.textContent).not.toContain("to earn back")
    expect(host.textContent).not.toContain("Earns")
    state.position = { ...state.position!, apy: 0.055 }
    // The sheet owns its direction once mounted: a fresh mount for the move out.
    act(() => root.render(<div />))
    act(() => root.render(<MoveFundsSheet direction="out" onClose={() => {}} />))
    type("10")
    await settle()
    expect(host.textContent).not.toContain("to earn back")
  })
})
