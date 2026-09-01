/**
 * The withdraw modal's money path: the typed amount is what lands, so the burn is charged that
 * plus the processor tip, MAX leaves room for the tip in exact token units, and only amounts the
 * decimal-safe parse accepts can reach the gateway. Plus the hand-off: the modal holds the user
 * through the prepare and sign beats, then closes and lets the burn finish without it.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"

const submit = vi.fn()
const balance = { walletAsset: null as { balance: number; balanceAtomic: bigint } | null }

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ ...balance, walletBalance: "0", assetsLoaded: true }),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({ submitSponsoredWithdrawal: submit }))
// Config resolves only after boot; the sandbox network is what the quote path below expects.
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
// The quote hook's sandbox path resolves the manifest tuple; an empty one makes the real
// `requireTupleField` throw, so the estimate is deterministically unavailable with no network fetch.
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({}),
  l1PublicClient: () => ({}),
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/hooks", () => ({ useProvingOutcome: vi.fn() }))
const openPanel = vi.fn()
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: () => openPanel() }))
vi.mock("@obsidion/web-ds", () => ({
  GradientSpinner: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

// Records what the modal hands the quote while leaving the real hook and estimate in place.
const quotedAmounts: string[] = []
vi.mock("../src/features/withdraw/withdrawQuote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/withdraw/withdrawQuote")>()
  return {
    ...actual,
    useWithdrawalQuote: (args: Parameters<typeof actual.useWithdrawalQuote>[0]) => {
      quotedAmounts.push(args.amountDisplay)
      return actual.useWithdrawalQuote(args)
    },
  }
})

const { WithdrawToWalletModal } = await import("../src/features/withdraw/WithdrawToWalletModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const RECIPIENT = "0x1111111111111111111111111111111111111111" as const

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("WithdrawToWalletModal", () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  const onDone = vi.fn()

  const input = () => container.querySelector("input") as HTMLInputElement
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text)!
  const type = (value: string) => act(async () => typeInto(input(), value))
  const click = (text: string) => act(async () => button(text).click())

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    submit.mockReset()
    submit.mockImplementation(() => new Promise(() => {}))
    onClose.mockReset()
    onDone.mockReset()
    openPanel.mockReset()
    balance.walletAsset = { balance: 4.11, balanceAtomic: parseUnits("4.11", 18) }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <WithdrawToWalletModal
            recipient={RECIPIENT}
            walletName="Rainbow"
            receiveAsset="DAI"
            onClose={onClose}
            onDone={onDone}
          />
        </ScreeningProvider>,
      )
    })
    // The modal screens the recipient before its CTA can enable.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("burns the typed amount plus the tip and carries the wallet name", async () => {
    await type("2")
    expect(container.textContent).toContain("$2.10")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    expect(submit).toHaveBeenCalledTimes(1)
    const [, recipient, charged, , alias] = submit.mock.calls[0]
    expect(recipient).toBe(RECIPIENT)
    expect(charged).toBe("2.1")
    expect(alias).toBe("Rainbow")
  })

  // The burn is the typed amount plus the tip, and the quote nets that tip off its own input. Quote
  // the typed amount instead and the tip comes off twice, under-stating every swap estimate.
  it("quotes the amount that is burned, not the amount typed", async () => {
    quotedAmounts.length = 0
    await type("2")
    expect(quotedAmounts.at(-1)).toBe("2.1")
  })

  it("hands an alternate receive selection to the gateway with the charged amount", async () => {
    await act(async () => {
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <WithdrawToWalletModal
            recipient={RECIPIENT}
            walletName="Rainbow"
            receiveAsset="USDC"
            onClose={onClose}
            onDone={onDone}
          />
        </ScreeningProvider>,
      )
    })
    await type("2")
    expect(container.textContent).toContain("Receive asUSDC")
    // Sandbox quoting is live now, so unavailability (the empty tuple above) lands only after
    // the debounce; the flow itself must not block on it.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(container.textContent).toContain("Estimate unavailable")
    // The dollar-denominated "You receive" row would restate the DAI INPUT, contradicting the
    // estimate directly above it — and it asserted a figure even while the estimate was
    // unavailable. The estimate is the only honest statement of what a swap delivers.
    expect(container.textContent).not.toContain("You receive")
    await click("Withdraw money")
    await click("Confirm Withdrawal")

    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0][2]).toBe("2.1")
    expect(submit.mock.calls[0][5]).toBe("USDC")
  })

  it("keeps the dollar You receive row on the direct DAI route", async () => {
    await type("2")
    await click("Withdraw money")
    expect(container.textContent).toContain("You receive")
    expect(container.textContent).toContain("$2.00")
  })

  it("MAX leaves room for the tip in exact token units and is not overspent", async () => {
    await click("MAX")
    expect(input().value).toBe("4.01")
    expect(container.textContent).not.toContain("Balance not enough")
    expect(button("Withdraw money").disabled).toBe(false)
  })

  it("blocks a charged total above the balance by one atomic unit", async () => {
    balance.walletAsset = { balance: 4.11, balanceAtomic: parseUnits("4.11", 18) - 1n }
    await type("4.01")
    expect(button("Withdraw money").disabled).toBe(true)
  })

  it("hands off to the notification bar once the passkey ceremony ends", async () => {
    let settle: (record: unknown) => void = () => {}
    submit.mockImplementation(() => new Promise((resolve) => (settle = resolve)))
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")

    // The prepare beat holds the user until the ceremony starts, then names what it is waiting on.
    expect(container.textContent).toContain("Preparing transaction…")
    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey…")
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => provingProgress.emitSigningEnd())
    expect(onClose).toHaveBeenCalled()
    expect(openPanel).toHaveBeenCalled()

    // The burn mines after the hand-off: the tracking sheet must not reopen over whatever the
    // user moved on to — the notification row is the way back in.
    await act(async () => settle({ localId: "w1" }))
    expect(onDone).not.toHaveBeenCalled()
  })

  it("refuses amounts the decimal-safe parse rejects even when parseFloat accepts them", async () => {
    await type("10,5")
    expect(button("Withdraw money").disabled).toBe(true)
    await type("1e2")
    expect(button("Withdraw money").disabled).toBe(true)
  })
})
