import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: vi.fn() }))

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
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/features/contacts/PayWorking", () => ({ PayWorking: () => null }))
const { simulation, verify } = vi.hoisted(() => ({ simulation: vi.fn(), verify: vi.fn() }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({ email: "a@example.com" }),
}))
vi.mock("../src/features/paylink/emailClaim", () => ({ obtainEmailL1Proof: verify }))
vi.mock("../src/features/withdraw/withdrawQuote", () => ({
  WITHDRAW_TIP_DISPLAY: "0.1",
  swapFloorAtomic: () => 1n,
  useSwapSimulation: simulation,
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
const escrow = `0x${"ee".repeat(20)}`
const proof = { vkey: ["key"], proof: ["proof"], public_inputs: ["caller"] }
const leg = { plan: { escrow } }
let container: HTMLDivElement
let root: Root
const onConfirm = vi.fn()
const planSwap = vi.fn(async () => leg as never)
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)!
const click = (text: string) => act(async () => button(text).click())

beforeEach(() => {
  onConfirm.mockReset()
  planSwap.mockClear()
  verify.mockReset()
  verify.mockResolvedValue(proof)
  simulation.mockReturnValue({
    status: "ready",
    fee: { relayerTip: 5n },
    estimate: { amountOut: 123n, decimals: 6 },
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function confirmSheet(amount: string | undefined = "25", flavor = "direct") {
  await act(async () =>
    root.render(
      <ClaimToL1Modal
        link={{ amount, status: "unclaimed", flavor } as never}
        ready
        onClose={() => {}}
        onHandOff={() => {}}
        onConfirm={onConfirm}
        planSwap={planSwap}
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

const pickAsset = async (asset: string, current = "DAI") => {
  await click(current)
  const option = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((b) =>
    b.textContent?.includes(asset),
  )!
  await act(async () => option.click())
}

describe("ClaimToL1Modal email swap", () => {
  it("plans the leg before the popup and binds the proof to its escrow", async () => {
    await confirmSheet("25", "email")
    await pickAsset("USDC")
    expect(planSwap).toHaveBeenCalledWith(recipient, "USDC", {
      relayerTip: 5n,
      amountOut: 123n,
      decimals: 6,
    })
    await click("Verify email with Google")
    expect(verify.mock.calls[0]![0]).toBe(escrow)
    await click("Confirm Withdrawal")
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ receiveAsset: "USDC", zkProof: proof, swap: leg }),
      expect.any(Function),
    )
  })

  it("holds verification until the leg is planned, and plans once", async () => {
    let finish!: (value: typeof leg) => void
    planSwap.mockReturnValueOnce(new Promise((r) => (finish = r)) as never)
    await confirmSheet("25", "email")
    await pickAsset("USDC")
    expect(button("Verify email with Google").disabled).toBe(true)
    await act(async () => finish(leg))
    expect(button("Verify email with Google").disabled).toBe(false)
    expect(planSwap).toHaveBeenCalledTimes(1)
  })

  it("drops a proof bound to the escrow when the asset changes back to DAI", async () => {
    await confirmSheet("25", "email")
    await pickAsset("USDC")
    await click("Verify email with Google")
    await pickAsset("DAI", "USDC")
    await click("Verify email with Google")
    expect(verify.mock.calls[1]![0]).toBe(recipient)
    await click("Confirm Withdrawal")
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ receiveAsset: "DAI", swap: undefined }),
      expect.any(Function),
    )
  })
})

describe("ClaimToL1Modal receive asset", () => {
  it("waits for the escrow amount even when a swap quote is ready", async () => {
    await confirmSheet("")
    await click("DAI")
    const option = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((b) =>
      b.textContent?.includes("USDC"),
    )!
    await act(async () => option.click())
    expect(button("Connecting…").disabled).toBe(true)
    await click("Connecting…")
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it("blocks a swap while its fee simulation is unavailable", async () => {
    simulation.mockReturnValue({ status: "unavailable" })
    await confirmSheet()
    await click("DAI")
    const option = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((b) =>
      b.textContent?.includes("USDC"),
    )!
    await act(async () => option.click())
    expect(button("Confirm Withdrawal").disabled).toBe(true)
    await click("Confirm Withdrawal")
    expect(onConfirm).not.toHaveBeenCalled()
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
        quote: { relayerTip: 5n, amountOut: 123n, decimals: 6 },
      }),
      expect.any(Function),
    )
  })
})
