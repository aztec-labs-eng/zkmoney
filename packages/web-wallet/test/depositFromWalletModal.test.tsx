/**
 * The wallet-funding sheet's gates: the charged total (amount + fee) against the wallet's balance,
 * the fee having loaded, the published limit on the gross send, the protocol ceiling on the credit,
 * screening, and the confirm step.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, type Hex } from "viem"
import { NOMINAL_USD_VALUATION, type UsdValuation } from "@obsidion/front-core"
import { TX_AMOUNT_CAP } from "@obsidion/sdk"
import type { L1TokenBalance } from "../src/features/deposit/l1DepositTokenBalance"
import type { DepositTokenOption } from "../src/features/deposit/loadDepositFacts"

const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Hex
const balance: { current: L1TokenBalance | undefined } = { current: undefined }
const screening = { cleared: true }
type DepositParams = {
  amountDisplay: string
  tokenSymbol: string
  token?: { address: Hex; decimals: number }
  onSubmitted?: (h: Hex) => void
}
const deposit = vi.fn(async (_params: DepositParams) => ({
  txHash: "0x01",
  address: "0xdeadbeef",
  name: "alice",
}))

const useL1TokenBalance = vi.hoisted(() => vi.fn())
vi.mock("../src/features/deposit/useL1TokenBalance", () => ({ useL1TokenBalance }))
vi.mock("../src/ui/screening", () => ({
  useScreenedAddress: () => ({ verdict: undefined, cleared: screening.cleared, rescreen: vi.fn() }),
  ScreeningNotice: () => <span>screening-notice</span>,
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ deposit }),
}))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
// Not sandbox: the balance ceiling only applies where nothing is minted on the way.
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "testnet", l1Chain: { name: "Sepolia" } }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
const fireEvent = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/analytics", () => ({
  fireEvent,
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "b",
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
    isLoading,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
    isLoading?: boolean
  }) => (
    <button type="button" onClick={onClick} disabled={isDisabled || isLoading}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ onClick }: { onClick?: () => void }) => (
    <button type="button" aria-label="Close" onClick={onClick} />
  ),
}))

const { DepositFromWalletModal } = await import("../src/features/deposit/DepositFromWalletModal")

const l1 = {
  account: ACCOUNT,
  accounts: [ACCOUNT],
  chainId: 1,
  walletName: "Rainbow",
  connecting: false,
  wrongChain: false,
  connect: async () => {},
  disconnect: () => {},
  switchNetwork: async () => {},
  selectAccount: () => {},
  switchAccount: async () => {},
} as never

const token: DepositTokenOption = { symbol: "DAI", decimals: 18, icon: "" }
const holds = (display: string): L1TokenBalance => ({
  raw: BigInt(Math.round(Number(display) * 1e6)) * 10n ** 12n,
  value: Number(display),
  display: `${display} DAI`,
  symbol: "DAI",
  decimals: 18,
})

let container: HTMLDivElement
let root: Root
const onClose = vi.fn()
const onSent = vi.fn()
const onSendFailed = vi.fn()

async function render(
  fee?: string,
  pick = token,
  /** `null`: no valuation for this token. */
  valuation: UsdValuation | null = NOMINAL_USD_VALUATION,
) {
  await act(async () => {
    root.render(
      <DepositFromWalletModal
        l1={l1}
        deposit={{ address: "0xdeadbeef" as Hex, name: "alice" }}
        token={pick}
        fee={fee}
        valuation={valuation ?? undefined}
        onClose={onClose}
        onSent={onSent}
        onSendFailed={onSendFailed}
      />,
    )
  })
}
async function type(value: string) {
  const input = container.querySelector("input")!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const button = (title: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)!

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  balance.current = holds("10")
  useL1TokenBalance.mockReset().mockImplementation(() => balance.current)
  screening.cleared = true
  deposit.mockClear()
  fireEvent.mockClear()
  onClose.mockClear()
  onSent.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("DepositFromWalletModal", () => {
  it("charges amount + fee and blocks when that total exceeds the balance", async () => {
    await render("0.5")
    await type("9.6")
    expect(button("Deposit funds").disabled).toBe(true)
    expect(container.textContent).toContain("Not enough funds")
    await type("9.5")
    expect(button("Deposit funds").disabled).toBe(false)
    expect(container.textContent).toContain("$10")
  })

  it("stays enabled when the balance could not be read", async () => {
    balance.current = undefined
    await render("0.5")
    await type("5")
    expect(button("Deposit funds").disabled).toBe(false)
  })

  it("cannot submit until the fee is known", async () => {
    await render(undefined)
    await type("5")
    expect(button("Deposit funds").disabled).toBe(true)
  })

  it("shows the minimum and the maximum per deposit, and its basis, before anything is typed", async () => {
    await render("0.5")
    const limits = container.querySelector('[data-testid="operation-limits"]')!.textContent
    expect(limits).toContain("Minimum$1")
    expect(limits).toContain("Maximum per deposit$2,500")
    expect(limits).toContain("sent, including fees")
    expect(limits).toContain("counts 1 DAI as $1")
    expect(limits).toContain("not a market price")
    expect(container.textContent).toContain("Amount to receive")
    for (const label of ["You send", "Fee", "You receive"]) {
      expect(container.textContent).toContain(label)
    }
  })

  it("counts the gross send, fee included, against the $2,500 limit and offers the largest amount that fits", async () => {
    balance.current = holds("5000")
    await render("0.5")
    await type("2499.5")
    expect(button("Deposit funds").disabled).toBe(false)
    expect(container.textContent).toContain("You send$2,500")
    expect(container.querySelector('[data-testid="limit-notice"]')).toBeNull()

    await type("2499.51")
    expect(button("Deposit funds").disabled).toBe(true)
    const notice = container.querySelector('[data-testid="limit-notice"]')!
    expect(notice.textContent).toContain("Each deposit can send up to $2,500, including fees.")
    expect(notice.textContent).toContain("make separate deposits")
    expect(notice.textContent).toContain("pays its own fee")
    // Nothing lands, so nothing is quoted as sent or received either.
    expect(container.textContent).toContain("You send$--")
    expect(container.textContent).toContain("You receive$--")

    // The correction is the user's choice, never applied on its own.
    expect(container.querySelector("input")!.value).toBe("2499.51")
    await act(async () => button("Use maximum ($2,499.50)").click())
    expect(container.querySelector("input")!.value).toBe("2499.5")
    expect(button("Deposit funds").disabled).toBe(false)
  })

  it("never shows the internal settlement ceiling as a deposit limit", async () => {
    balance.current = holds("5000")
    await render("0.5")
    await type(formatUnits(TX_AMOUNT_CAP + 10n ** 18n, 18))
    expect(button("Deposit funds").disabled).toBe(true)
    expect(container.textContent).not.toMatch(/2,?583/)
  })

  it("checks the credit against the protocol ceiling separately from the published limit", async () => {
    // A valuation under a dollar puts the published limit above the ceiling, so only the ceiling
    // stops 2,583.01; the correction names no figure for it.
    const cheap: UsdValuation = { source: "test", usdPerToken: { numerator: 9n, denominator: 10n } }
    balance.current = holds("5000")
    await render("0.5", token, cheap)
    await type(formatUnits(TX_AMOUNT_CAP, 18))
    expect(button("Deposit funds").disabled).toBe(false)
    await type(`${formatUnits(TX_AMOUNT_CAP, 18)}.01`)
    expect(button("Deposit funds").disabled).toBe(true)
    const notice = container.querySelector('[data-testid="limit-notice"]')!
    expect(notice.textContent).toContain("over the network's maximum per deposit")
    expect(notice.textContent).not.toMatch(/2,?583/)
    await act(async () => button("Use maximum").click())
    expect(container.querySelector("input")!.value).toBe(formatUnits(TX_AMOUNT_CAP, 18))
  })

  it("refuses to send a token it cannot value against the limit", async () => {
    await render("0.5", token, null)
    expect(container.querySelector('[data-testid="limit-notice"]')!.textContent).toContain(
      "can't be checked against the $2,500 limit",
    )
    await type("5")
    expect(button("Deposit funds").disabled).toBe(true)
  })

  it("counts a 6-decimal token's send in its own units and does not promise a 1:1 swap", async () => {
    const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Hex
    const usdcToken = { address: USDC, symbol: "USDC", decimals: 6, icon: "" }
    balance.current = undefined
    await render("0.5", usdcToken)
    await type("2499.5")
    expect(button("Deposit funds").disabled).toBe(false)
    expect(container.textContent).toContain("USDC is swapped to DAI at the market rate")
    expect(container.textContent).toContain("counts 1 USDC as $1")
    await type("2499.51")
    expect(button("Deposit funds").disabled).toBe(true)
  })

  it("is gated on the sender clearing screening", async () => {
    screening.cleared = false
    await render("0.5")
    await type("5")
    expect(button("Deposit funds").disabled).toBe(true)
    expect(container.textContent).toContain("screening-notice")
  })

  it("confirms before transferring the charged total, and cannot be dismissed mid-transfer", async () => {
    let resolveDeposit!: () => void
    deposit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeposit = () => resolve({ txHash: "0x01", address: "0xdeadbeef", name: "alice" })
        }),
    )
    await render("0.5")
    await type("2")
    await act(async () => button("Deposit funds").click())
    expect(deposit).not.toHaveBeenCalled()
    expect(container.textContent).toContain("Confirm deposit")
    await act(async () => button("Confirm deposit").click())
    expect(deposit.mock.calls[0][0]).toMatchObject({ amountDisplay: "2.5", tokenSymbol: "DAI" })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
    )
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => resolveDeposit())
    // The connected-wallet leg of the deposit funnel: funded is stamped with its funding source.
    expect(fireEvent).toHaveBeenCalledWith(
      "deposit_funded",
      expect.objectContaining({ funding: "wallet" }),
    )
  })

  it("transfers the picked token, not the manifest one", async () => {
    const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Hex
    await render("0.5", { address: USDC, symbol: "USDC", decimals: 6, icon: "" })
    expect(useL1TokenBalance).toHaveBeenCalledWith(expect.objectContaining({ token: USDC }))
    await type("2")
    await act(async () => button("Deposit funds").click())
    await act(async () => button("Confirm deposit").click())
    expect(deposit.mock.calls[0][0]).toMatchObject({
      amountDisplay: "2.5",
      tokenSymbol: "USDC",
      token: { address: USDC, decimals: 6 },
    })
  })

  it("hands off once broadcast and reports a later confirmation failure to the caller", async () => {
    deposit.mockImplementationOnce(async (params) => {
      params.onSubmitted?.("0xabc")
      throw new Error("reverted")
    })
    await render("0.5")
    await type("2")
    await act(async () => button("Deposit funds").click())
    await act(async () => button("Confirm deposit").click())
    // The charged amount is the whole figure the caller needs; the fee is already inside it.
    expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ txHash: "0xabc", amount: "2.5" }))
    expect(onSendFailed).toHaveBeenCalled()
    // A reverted confirmation is a failure, never a funded funnel step.
    expect(fireEvent).not.toHaveBeenCalledWith("deposit_funded", expect.anything())
    expect(fireEvent).toHaveBeenCalledWith(
      "action_failed",
      expect.objectContaining({ action: "deposit:send" }),
    )
  })
})
