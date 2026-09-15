/**
 * The withdraw modal's money path: the typed amount is what lands, so the burn is charged that plus
 * the whole fee (the processor tip and the portal's cut), MAX leaves room for that fee in exact
 * token units, and only amounts the decimal-safe parse accepts can reach the gateway. Plus the
 * hand-off: the modal holds the user through the prepare and sign beats, then closes and lets the
 * burn finish without it.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { makeAbortError, markSending, operationStatus, startOperation } from "@obsidion/sdk"
import { fireEvent } from "../src/lib/analytics"
import { showErrorModal, showReportableError } from "../src/errors/errorModal"
import { provingProgress } from "@obsidion/proving-progress"

const submit = vi.fn()
// What the mocked portal reads back as FPC_FUNDING_CUT, so the fee is the tip plus a quarter.
const CUT = vi.hoisted(() => 250_000_000_000_000_000n)
const FEE = "0.35"
const balance = { walletAsset: null as { balance: number; balanceAtomic: bigint } | null }
// The cut is cached per portal, so a case wanting a different read names its own portal.
const DEFAULT_PORTAL = `0x${"70".repeat(20)}`
const portalControl = vi.hoisted(() => ({
  address: `0x${"70".repeat(20)}`,
  cut: 250_000_000_000_000_000n,
  fail: false,
}))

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
// A tuple with the portal alone prices the direct route off the mocked FPC_FUNDING_CUT read and
// leaves the swap simulation's own fields missing, so a swap route is deterministically unavailable
// with no network fetch.
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ portal: portalControl.address }),
  l1PublicClient: () => ({
    readContract: async () => {
      if (portalControl.fail) throw new Error("portal read refused")
      return portalControl.cut
    },
  }),
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({
  showReportableError: vi.fn(),
  showErrorModal: vi.fn(),
}))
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

const { FEE_UNAVAILABLE_COPY } = await import("../src/features/withdraw/withdrawQuote")
const { WithdrawToWalletModal } = await import("../src/features/withdraw/WithdrawToWalletModal")
const { SubmittedTxError, runUserFlow } = await import("../src/features/provingGate")

/** Runs `body` as the withdrawal flow does: it owns the screen's id until it settles. */
function asFlow(body: (operationId: string) => Promise<unknown>) {
  submit.mockImplementation((...args: unknown[]) => {
    const operationId = args[7] as string
    return runUserFlow(() => body(operationId), { operationId })
  })
}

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
  const renderSwapRoute = () =>
    act(async () => {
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

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.mocked(fireEvent).mockClear()
    vi.mocked(showErrorModal).mockClear()
    vi.mocked(showReportableError).mockClear()
    submit.mockReset()
    submit.mockImplementation(() => new Promise(() => {}))
    onClose.mockReset()
    onDone.mockReset()
    openPanel.mockReset()
    balance.walletAsset = { balance: 4.11, balanceAtomic: parseUnits("4.11", 18) }
    portalControl.address = DEFAULT_PORTAL
    portalControl.cut = CUT
    portalControl.fail = false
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

  it("burns the typed amount plus the whole fee and carries the wallet name", async () => {
    await type("2")
    expect(container.textContent).toContain("$2.35")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    expect(submit).toHaveBeenCalledTimes(1)
    const [, recipient, charged, , alias, , , operationId] = submit.mock.calls[0]
    expect(recipient).toBe(RECIPIENT)
    expect(charged).toBe("2.35")
    expect(alias).toBe("Rainbow")
    expect(operationId).toMatch(/^withdraw_/)
  })

  it("charges the fee on top of the typed amount and hands the recipient what was typed", async () => {
    await type("2")
    const row = (label: string) =>
      Array.from(container.querySelectorAll(".ww-deposit__fact"))
        .find((f) => f.querySelector("span")?.textContent === label)
        ?.querySelector("b")?.textContent
    expect(row("Fee")).toBe(`+$${FEE}`)
    await click("Withdraw money")
    expect(row("You receive")).toBe("$2.00")
    expect(row("Total")).toBe("$2.35")
  })

  // A swap escrow's simulation nets the processor tip off its own input, so it is handed the burn.
  // Simulate the typed amount instead and the tip comes off twice, under-stating every estimate.
  it("simulates the amount that is burned, not the amount typed", async () => {
    await renderSwapRoute()
    quotedAmounts.length = 0
    await type("2")
    expect(quotedAmounts.at(-1)).toBe(parseUnits("2.1", 18))
  })

  it("keeps the direct route's minimum at the flat $1 whatever the portal's cut", async () => {
    // A cut above a dollar would otherwise raise the placeholder above the route's real minimum:
    // the direct route charges its fee on top of the typed amount.
    portalControl.address = `0x${"72".repeat(20)}`
    portalControl.cut = parseUnits("2", 18)
    await type("1.5")
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(input().placeholder).toBe("Minimum $1")
    expect(button("Withdraw money").disabled).toBe(false)
  })

  it("says why the direct route has no figure when the portal's cut cannot be read", async () => {
    portalControl.address = `0x${"73".repeat(20)}`
    portalControl.fail = true
    await type("2")
    // The read is retried twice more before it is reported.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_800))
    })

    const row = (label: string) =>
      Array.from(container.querySelectorAll(".ww-deposit__fact"))
        .find((f) => f.querySelector("span")?.textContent === label)
        ?.querySelector("b")?.textContent
    expect(row("Fee")).toBe("$--")
    expect(container.textContent).toContain(FEE_UNAVAILABLE_COPY)
    expect(button("Withdraw money").disabled).toBe(true)
  })

  it("closes a swap route whose fee cannot be simulated instead of guessing one", async () => {
    await renderSwapRoute()
    await type("2")
    expect(container.textContent).toContain("Receive asUSDC")
    // Unavailability (the swap fields missing from the tuple above) lands only after the debounce.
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

  it("MAX leaves room for the whole fee in exact token units and is not overspent", async () => {
    await click("MAX")
    expect(input().value).toBe("3.76")
    expect(container.textContent).not.toContain("Balance not enough")
    expect(button("Withdraw money").disabled).toBe(false)
  })

  it("blocks a charged total above the balance by one atomic unit", async () => {
    balance.walletAsset = { balance: 4.11, balanceAtomic: parseUnits("4.11", 18) - 1n }
    await type("3.76")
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
    let finishPrework!: () => void
    asFlow(async (operationId) => {
      await new Promise<void>((resolve) => {
        finishPrework = resolve
      })
      // The runner refuses an operation cancelled before it opens.
      if (operationStatus(operationId).cancelled) throw new Error("refused")
      return { localId: "w1" }
    })
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    await click("Cancel")
    expect(button("Cancelling…").disabled).toBe(true)
    await act(async () => finishPrework())
    expect(button("Confirm Withdrawal")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
    expect(showReportableError).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "proving_cancelled"),
    ).toEqual([["proving_cancelled", { flow: "withdraw", stage: "building" }]])
  })

  it("keeps Cancel through the passkey beat, and a cancel there returns to confirmation", async () => {
    asFlow(async (operationId) => {
      const op = startOperation("withdraw", operationId)
      try {
        await new Promise((_, reject) =>
          op.context.abortController.signal.addEventListener("abort", () =>
            reject(makeAbortError()),
          ),
        )
      } finally {
        op.end()
      }
    })
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    await act(async () => provingProgress.emitSigningStart())
    expect(container.textContent).toContain("Confirm with passkey…")

    await click("Cancel")
    expect(button("Confirm Withdrawal")).toBeDefined()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("a burn that may have been sent shows the notice and hands off, never the confirmation", async () => {
    onClose.mockImplementation(() => root.render(null))
    submit.mockRejectedValue(new SubmittedTxError(`0x${"0a".repeat(32)}`, new Error("timeout")))
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    expect(showErrorModal).toHaveBeenCalledWith(expect.objectContaining({ title: "Not confirmed" }))
    expect(showReportableError).not.toHaveBeenCalled()
    expect(openPanel).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
    expect(container.textContent).toBe("")
  })

  it("offers no Cancel once the burn is being sent, and its failure stays a failure", async () => {
    let rejectWithdrawal!: (error: Error) => void
    asFlow(async (operationId) => {
      const op = startOperation("withdraw", operationId)
      markSending(op.context)
      try {
        await new Promise((_, reject) => {
          rejectWithdrawal = reject
        })
      } finally {
        op.end()
      }
    })
    await type("2")
    await click("Withdraw money")
    await click("Confirm Withdrawal")
    expect(button("Cancel").disabled).toBe(true)
    await act(async () => rejectWithdrawal(new Error("Withdrawal failed")))
    expect(fireEvent).toHaveBeenCalledWith("action_failed", {
      action: "withdraw:submit",
      code: "x",
    })
    await act(async () => root.render(null))
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
})
