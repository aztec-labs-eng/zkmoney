/**
 * A swap route has to leave the escrow something to swap after the processor tip, the portal's FPC
 * cut and the escrow's relayer tip. Below that floor `planSwapOnWithdraw` throws at submit, so the
 * form must refuse the amount instead. Boundaries are derived from the tip constants, so retuning
 * a tip cannot leave this passing vacuously.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits } from "viem"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { SWAP_ON_WITHDRAW_RELAYER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import { usdFigure } from "../src/ui/format"

// The mocked portal reads FPC_FUNDING_CUT as 0, so the floor is the two tips.
const FLOOR = WITHDRAW_PROCESSOR_TIP + SWAP_ON_WITHDRAW_RELAYER_TIP
const AT_FLOOR = formatUnits(FLOOR, 18)
const BELOW_FLOOR = formatUnits(FLOOR - 10n ** 18n, 18)
const ABOVE_FLOOR = formatUnits(FLOOR + 10n ** 18n, 18)

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({
    walletAsset: { symbol: "DAI", decimals: 18, balance: 500, balanceAtomic: 500n * 10n ** 18n },
    walletBalance: "500",
    assetsLoaded: true,
  }),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  submitSponsoredWithdrawal: vi.fn(),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox" }),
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
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/hooks", () => ({ useProvingOutcome: vi.fn() }))
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: vi.fn() }))
vi.mock("@obsidion/web-ds", () => ({
  GradientSpinner: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button onClick={onClick} disabled={isDisabled}>
      {title}
    </button>
  ),
}))

const { WithdrawToWalletModal } = await import("../src/features/withdraw/WithdrawToWalletModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const RECIPIENT = `0x${"dd".repeat(20)}` as const

describe("WithdrawToWalletModal — swap floor", () => {
  let container: HTMLDivElement
  let root: Root

  const input = () => container.querySelector("input") as HTMLInputElement
  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title) as
      | HTMLButtonElement
      | undefined

  // The screening verdict and the manifest-derived floor both settle asynchronously.
  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  const type = async (value: string) => {
    await act(async () => {
      const el = input()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <WithdrawToWalletModal
            recipient={RECIPIENT}
            receiveAsset="USDC"
            onClose={vi.fn()}
            onDone={vi.fn()}
          />
        </ScreeningProvider>,
      )
    })
    await settle()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("refuses an amount at or below the floor the escrow needs", async () => {
    await type(BELOW_FLOOR)
    expect(button("Withdraw money")?.disabled).toBe(true)
    await type(AT_FLOOR)
    expect(button("Withdraw money")?.disabled).toBe(true)
  })

  it("accepts an amount that leaves the escrow something to swap", async () => {
    await type(ABOVE_FLOOR)
    expect(button("Withdraw money")?.disabled).toBe(false)
  })

  // The floor doubles as the swap route's all-in fee; the row must show it whole, not the
  // processor tip alone.
  it("shows the all-in swap fee", async () => {
    const fee = Array.from(container.querySelectorAll(".ww-deposit__fact")).find(
      (f) => f.querySelector("span")?.textContent === "Fee",
    )
    expect(fee?.querySelector("b")?.textContent).toBe(usdFigure(formatUnits(FLOOR, 18)))
  })
})
