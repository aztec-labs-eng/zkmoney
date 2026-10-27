import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const ONE = 10n ** 18n
const state = vi.hoisted(() => ({
  quote: vi.fn(),
  swap: vi.fn(),
  balances: vi.fn(),
  source: {} as object,
}))
state.source = { quote: state.quote, swap: state.swap, balances: state.balances }
vi.mock("@obsidion/front-core", () => ({
  SwapFeeError: class SwapFeeError extends Error {
    constructor(readonly fees: bigint) {
      super("fees")
    }
  },
  savingsMoveEta: () => undefined,
  normalizeAmountInput: (v: string) => v,
  tokenAmount: (v: string) => v,
  AMOUNT_MAX_DECIMALS: 18,
  decimalPlaces: (v: string) => (v.split(".")[1] ?? "").length,
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "14:32",
  isDecimalAmount: (v: string) => /^\d+(\.\d+)?$/.test(v),
  isSafeAmountNumber: () => true,
}))
vi.mock("../src/features/swaps/SwapsProvider", () => ({
  useSwaps: () => state.source,
}))
vi.mock("../src/features/swaps/swapsGateway", () => ({
  SwapQuoteChangedError: class SwapQuoteChangedError extends Error {},
}))
vi.mock("@obsidion/passkey-web", () => ({ isPasskeyCancelled: () => false }))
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
vi.mock("../src/features/savings/savingsMoveTiming", () => ({
  useSavingsMoveTiming: () => undefined,
  savingsEtaCopy: () => "",
}))
vi.mock("../src/features/allowance/SponsoredActionNotice", () => ({
  SponsoredActionNotice: () => null,
  useSponsoredActionBlock: () => undefined,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "x" }))
import { SWAP_PRIVACY_NOTE, SwapSheet } from "../src/features/swaps/SwapSheet"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.useFakeTimers()
  state.balances.mockResolvedValue([
    { role: "dai", symbol: "DAI", decimals: 18, balance: 100n * ONE },
    { role: "weth", symbol: "WETH", decimals: 18, balance: ONE / 10n },
  ])
  state.quote.mockReset()
  state.swap.mockReset()
  state.quote.mockImplementation(async (from: string, to: string, amount: bigint) => ({
    from,
    to,
    amount,
    withdrawalFee: ONE / 10n,
    relayerTip: 2n * ONE,
    walletFee: 0n,
    amountIn: amount - ONE / 10n - 2n * ONE,
    expectedOut: ((amount - ONE / 10n - 2n * ONE) * ONE) / (3000n * ONE),
    minOut: ((((amount - ONE / 10n - 2n * ONE) * ONE) / (3000n * ONE)) * 9950n) / 10_000n,
    slippageBps: 50n,
    path: "0x",
  }))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Amount to swap"]')!
const type = (value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input(), value)
    input().dispatchEvent(new Event("input", { bubbles: true }))
  })
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
  })

describe("SwapSheet", () => {
  it("quotes the rate, every fee, what lands and the privacy boundary before the review", async () => {
    act(() => root.render(<SwapSheet onClose={() => {}} />))
    await settle()
    expect(host.textContent).toContain("Available: 100 DAI")

    type("52.1")
    await settle()

    expect(state.quote).toHaveBeenCalledWith("dai", "weth", (521n * ONE) / 10n)
    expect(host.textContent).toContain("1 DAI ≈ 0.000333 WETH")
    expect(host.textContent).toContain("Protocol fee0.1 DAI")
    expect(host.textContent).toContain("Network fee2 DAI")
    expect(host.textContent).toContain("zk.money feeFree")
    expect(host.textContent).toContain("You receive≈ 0.016666 WETH")
    expect(host.textContent).toContain("At least (0.5% slippage)0.016583 WETH")
    expect(host.textContent).toContain(SWAP_PRIVACY_NOTE)
    expect(button("Review").disabled).toBe(false)
  })

  it("swaps the other way after a flip and sends the quoted amount on confirm", async () => {
    act(() => root.render(<SwapSheet onClose={() => {}} />))
    await settle()
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Swap direction"]')!.click())
    expect(host.textContent).toContain("Available: 0.1 WETH")
    state.quote.mockImplementation(async (from: string, to: string, amount: bigint) => ({
      from,
      to,
      amount,
      withdrawalFee: 0n,
      relayerTip: ONE / 1000n,
      walletFee: 0n,
      amountIn: amount - ONE / 1000n,
      expectedOut: 2970n * (amount - ONE / 1000n),
      minOut: 2950n * (amount - ONE / 1000n),
      slippageBps: 50n,
      path: "0x",
    }))

    type("0.05")
    await settle()
    act(() => button("Review").click())
    await act(async () => button("Confirm swap").click())

    expect(state.swap).toHaveBeenCalledWith("weth", "dai", ONE / 20n, expect.any(Function))
  })

  it("refuses an amount above the balance without quoting it", async () => {
    act(() => root.render(<SwapSheet onClose={() => {}} />))
    await settle()

    type("150")
    await settle()

    expect(host.textContent).toContain("Balance not enough")
    expect(state.quote).not.toHaveBeenCalled()
  })
})
