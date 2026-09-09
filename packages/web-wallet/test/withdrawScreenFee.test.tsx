/**
 * The fee row on the withdraw form is the first figure a user sees, and it has to be the one the
 * amount and confirm steps go on to charge. A swap route pays the whole floor — processor tip, the
 * portal's FPC cut and the escrow's relayer tip — so the row must not keep showing the direct
 * route's tip after the receive asset changes. Boundaries come off the tip constants, so retuning
 * a tip cannot leave this passing vacuously.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits } from "viem"
import { SWAP_ON_WITHDRAW_RELAYER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

// The mocked portal reads FPC_FUNDING_CUT as 0, so the swap floor is the two tips.
const SWAP_FLOOR = WITHDRAW_PROCESSOR_TIP + SWAP_ON_WITHDRAW_RELAYER_TIP

vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: null, walletName: null, connect: vi.fn(), disconnect: vi.fn() }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: { get: () => ({ getEntries: async () => [] }) },
  useBalance: () => ({ walletAsset: { symbol: "DAI", decimals: 18 } }),
}))
vi.mock("../src/features/withdraw/useWithdrawals", () => ({
  useWithdrawals: () => ({ records: [] }),
}))
vi.mock("../src/features/withdraw/WithdrawToWalletModal", () => ({
  WithdrawToWalletModal: () => null,
}))
vi.mock("../src/ui/screens/WithdrawalDetailModal", () => ({ WithdrawalDetailModal: () => null }))
vi.mock("../src/ui/screening", () => ({
  ScreeningNotice: () => null,
  useScreenedAddress: () => ({ verdict: "clear", cleared: true, rescreen: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 11155111, l1RpcUrl: "", network: "sandbox" }),
  l1Transport: () => ({}),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({
    portal: `0x${"70".repeat(20)}`,
    swapEscrowFactory: `0x${"fa".repeat(20)}`,
  }),
  l1PublicClient: () => ({ readContract: async () => 0n }),
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: () => null,
}))

const { MemoryRouter } = await import("react-router-dom")
const { WithdrawScreen } = await import("../src/features/withdraw/WithdrawScreen")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("WithdrawScreen — fee row", () => {
  let container: HTMLDivElement
  let root: Root

  const feeValue = () =>
    Array.from(container.querySelectorAll(".ww-deposit__fact"))
      .find((fact) => fact.querySelector("span")?.textContent === "Fee")
      ?.querySelector("b")?.textContent

  // The manifest-derived floor settles asynchronously.
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

  const click = (el: Element | undefined) =>
    act(async () => {
      expect(el).toBeDefined()
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  const pickReceiveAsset = async (symbol: string) => {
    await click(container.querySelector(".ww-deposit__pill") ?? undefined)
    await click(
      Array.from(container.querySelectorAll('[role="option"]')).find(
        (o) => o.querySelector("b")?.textContent === symbol,
      ),
    )
    await settle()
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter>
          <WithdrawScreen />
        </MemoryRouter>,
      )
    })
    await settle()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("charges the processor tip alone for the direct DAI route", () => {
    expect(feeValue()).toBe(`${formatUnits(WITHDRAW_PROCESSOR_TIP, 18)} DAI`)
  })

  it("shows the all-in swap floor once a swap route is picked", async () => {
    await pickReceiveAsset("USDC")

    expect(feeValue()).toBe(`${formatUnits(SWAP_FLOOR, 18)} DAI`)
    expect(feeValue()).not.toBe(`${formatUnits(WITHDRAW_PROCESSOR_TIP, 18)} DAI`)
  })
})
