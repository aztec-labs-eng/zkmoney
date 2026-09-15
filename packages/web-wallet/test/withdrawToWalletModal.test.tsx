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
import { fireEvent } from "../src/lib/analytics"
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
// The swap simulation resolves the manifest tuple; an empty one makes the real `requireTupleField`
// throw, so a swap route is deterministically unavailable with no network fetch.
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

// Records what the modal hands the simulation while leaving the real hook and estimate in place.
const quotedAmounts: (bigint | undefined)[] = []
vi.mock("../src/features/withdraw/withdrawQuote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/withdraw/withdrawQuote")>()
  return {
    ...actual,
    useSwapSimulation: (args: Parameters<typeof actual.useSwapSimulation>[0]) => {
      quotedAmounts.push(args.amountAtomic)
      return actual.useSwapSimulation(args)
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
    vi.mocked(fireEvent).mockClear()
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

  // The burn is the typed amount plus the tip, and the simulation nets that tip off its own input.
  // Simulate the typed amount instead and the tip comes off twice, under-stating every swap estimate.
  it("simulates the amount that is burned, not the amount typed", async () => {
    quotedAmounts.length = 0
    await type("2")
    expect(quotedAmounts.at(-1)).toBe(parseUnits("2.1", 18))
  })

  it("closes a swap route whose fee cannot be simulated instead of guessing one", async () => {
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
    // Unavailability (the empty tuple above) lands only after the debounce.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(container.textContent).toContain("Estimate unavailable")
    expect(container.textContent).toContain("Swap fee unavailable, withdraw DAI instead.")
    // The dollar-denominated "You receive" row would restate the DAI INPUT, contradicting the
    // estimate directly above it. The estimate is the only honest statement of what a swap delivers.
    expect(container.textContent).not.toContain("You receive")
    // No simulated tip, nothing to commit the escrow to: the route is closed, not defaulted.
    expect(button("Withdraw money").disabled).toBe(true)
    expect(submit).not.toHaveBeenCalled()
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
    onClose.mockImplementation(() => root.render(null))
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
    expect(container.textContent).toBe("")
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())

    // The burn mines after the hand-off: the tracking sheet must not reopen over whatever the
    // user moved on to — the notification row is the way back in.
    await act(async () => settle({ localId: "w1" }))
    expect(onDone).not.toHaveBeenCalled()
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("refuses amounts the decimal-safe parse rejects even when parseFloat accepts them", async () => {
    await type("10,5")
    expect(button("Withdraw money").disabled).toBe(true)
    await type("1e2")
    expect(button("Withdraw money").disabled).toBe(true)
  })

  it("does not report cancellation when completion closes the modal without signing", async () => {
    let settle!: (record: unknown) => void
    submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve
        }),
    )
    onDone.mockImplementation(() => root.render(null))
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    await act(async () => settle({ localId: "w1" }))
    expect(container.textContent).toBe("")
    expect(fireEvent).toHaveBeenCalledWith("withdraw_submitted", expect.anything())
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
  it("reports an accepted pre-prove cancellation exactly once", async () => {
    let continueWithdrawal!: () => void
    submit.mockImplementation(async (_deps, _recipient, _amount, onStage) => {
      await new Promise<void>((resolve) => {
        continueWithdrawal = resolve
      })
      onStage("proving")
      return { localId: "w1" }
    })
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    await click("Cancel")
    await act(async () => continueWithdrawal())
    expect(button("Confirm Withdrawal")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "proving_cancelled"),
    ).toEqual([["proving_cancelled", { flow: "withdraw", stage: "building" }]])
  })

  it("preserves a failure after a Cancel click that was too late to abort", async () => {
    let advance!: (stage: string) => void
    let rejectWithdrawal!: (error: Error) => void
    submit.mockImplementation((_deps, _recipient, _amount, onStage) => {
      advance = onStage
      return new Promise((_, reject) => {
        rejectWithdrawal = reject
      })
    })
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    const cancel = button("Cancel")
    expect(cancel.disabled).toBe(false)
    await act(async () => {
      advance("proving")
      // React has not yet removed the Cancel handler for the new stage.
      cancel.click()
      rejectWithdrawal(new Error("Withdrawal failed"))
    })
    expect(fireEvent).toHaveBeenCalledWith("action_failed", {
      action: "withdraw:submit",
      code: "x",
    })
    await act(async () => root.render(null))
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
})
