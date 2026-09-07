import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ swapEscrowFactory: `0x${"11".repeat(20)}` }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({ useL1Wallet: () => ({}) }))
vi.mock("../src/features/withdraw/WithdrawScreen", () => ({ useSavedL1Wallets: () => [] }))
vi.mock("../src/features/withdraw/WithdrawToWalletModal", () => ({ WITHDRAW_TIP_DISPLAY: "0.1" }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("../src/ui/screening", () => ({
  useScreenedAddress: () => ({ screener: {}, cleared: true }),
  ScreeningNotice: () => null,
}))
vi.mock("../src/ui/hooks", () => ({ useProvingOutcome: vi.fn() }))
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/features/contacts/PayWorking", () => ({ PayWorking: () => null }))
vi.mock("../src/features/withdraw/withdrawQuote", () => ({
  useSwapMinimumAtomic: () => 1n,
  useWithdrawalQuote: () => ({ status: "ready", amountOut: 123n, decimals: 6 }),
  WithdrawalEstimate: () => <span>Swap estimate</span>,
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { ClaimToL1Modal } = await import("../src/features/paylink/ClaimToL1Modal")
const recipient = `0x${"11".repeat(20)}`
let container: HTMLDivElement
let root: Root
const onConfirm = vi.fn()
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)!
const click = (text: string) => act(async () => button(text).click())

beforeEach(() => {
  onConfirm.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function confirmSheet(allowSwap?: boolean) {
  await act(async () =>
    root.render(
      <ClaimToL1Modal
        link={{ amount: "25" } as never}
        ready
        allowSwap={allowSwap}
        onClose={() => {}}
        onHandOff={() => {}}
        onConfirm={onConfirm}
      />,
    ),
  )
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>(
      'input[placeholder="Enter or paste address"]',
    )!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      recipient,
    )
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await click("Continue")
}

describe("ClaimToL1Modal receive asset", () => {
  it("shows and submits only DAI when the caller cannot swap, even with a swap factory", async () => {
    await confirmSheet(false)
    expect(container.querySelector('[aria-haspopup="listbox"]')).toBeNull()
    expect(container.textContent).toContain("Receive asDAI")
    await click("Confirm Withdrawal")
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient,
        receiveAsset: "DAI",
        quote: undefined,
      }),
      expect.any(Function),
    )
  })

  it("preserves swap selection and the confirm-time quote for account-backed claims", async () => {
    await confirmSheet()
    await click("DAI")
    const option = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((b) =>
      b.textContent?.includes("USDC"),
    )!
    await act(async () => option.click())
    expect(container.textContent).toContain("Swap estimate")
    await click("Confirm Withdrawal")
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient,
        receiveAsset: "USDC",
        quote: { amountOut: 123n, decimals: 6 },
      }),
      expect.any(Function),
    )
  })
})
