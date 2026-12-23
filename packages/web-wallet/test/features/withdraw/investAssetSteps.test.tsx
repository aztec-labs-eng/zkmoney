/**
 * The withdraw flow's amount step for an investing asset: its speed, and what it offers when the
 * Ethereum address check fails. The withdrawal it shows is a fake with only the fields the step
 * reads.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import sheetCopy from "@obsidion/wallet-features/withdraw/investWithdraw.copy"
import speedCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/SpeedCards/SpeedCards.copy"
import flowCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { fmt } from "../../../src/lib/fmt"
import { etaLabel } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import type { WithdrawalEta } from "@obsidion/front-core/headless"
import { InvestAssetSteps } from "../../../src/ui/withdraw/WithdrawFlow/InvestAssetSteps/InvestAssetSteps"
import type { InvestWithdrawal } from "../../../src/ui/withdraw/useInvestWithdraw"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const ADDRESS = `0x${"dd".repeat(20)}`
const WHO = "demo.zk.money"

/** A form whose address check `screenFailed` says failed, retried through `rescreen`. */
const withdrawal = (
  screenFailed: boolean,
  rescreen: () => void,
  over: Partial<Record<keyof InvestWithdrawal, unknown>> = {},
) =>
  ({
    symbol: "ETH",
    decimals: 18,
    units: 5n * 10n ** 17n,
    phase: "form",
    amount: "",
    type: () => {},
    max: 5n * 10n ** 17n,
    useMax: () => {},
    figure: () => "0.5 ETH",
    quote: { status: "waiting", late: false },
    fee: { label: sheetCopy.fee, value: sheetCopy.noFigure },
    receives: { label: sheetCopy.receives, value: sheetCopy.noFigure },
    addressLine: screenFailed ? sheetCopy.address.unchecked : undefined,
    screenFailed,
    screened: { rescreen },
    flow: { review: () => {} },
    leave: () => {},
    ...over,
  } as unknown as InvestWithdrawal)

const FEE = "0.0005 ETH ($1.71)"
const QUOTE = {
  amount: 25n * 10n ** 16n,
  receives: 2495n * 10n ** 14n,
  output: { token: "ETH", decimals: 18 },
}
/** 0.25 ETH typed, with its quote at `status`. */
const typed = (status: "idle" | "waiting" | "failed" | "answered", over = {}) =>
  withdrawal(false, () => {}, {
    amount: "0.25",
    atomic: QUOTE.amount,
    quote: status === "waiting" ? { status, late: false } : { status },
    quoted: status === "answered" ? QUOTE : undefined,
    fee: { label: sheetCopy.fee, value: status === "answered" ? FEE : sheetCopy.noFigure },
    ...over,
  })

describe("InvestAssetSteps", () => {
  let container: HTMLDivElement
  let root: Root
  const render = (w: InvestWithdrawal, standardEta?: WithdrawalEta) =>
    act(async () =>
      root.render(
        <InvestAssetSteps
          withdrawal={w}
          coin="ETH"
          standardEta={standardEta}
          from={{ icon: null, symbol: "ETH", detail: "Investments" }}
          fromWho={WHO}
          to={{ who: ADDRESS, name: ADDRESS, address: ADDRESS }}
          network={{ chainId: 1, name: "Ethereum" }}
          onClose={() => {}}
        />,
      ),
    )
  const feeNote = () => {
    const to = container.querySelector('[data-testid="withdraw-to"]')!
    const figure = to.querySelector(".ww-available")
    return { text: figure?.textContent, loading: figure?.getAttribute("aria-busy") === "true" }
  }
  const retry = () => container.querySelector('[data-testid="withdraw-invest-rescreen"]')

  beforeEach(() => {
    openTestSession()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
  })

  it("names the account From draws on, as Wallet's amount does", async () => {
    await render(withdrawal(false, vi.fn()))

    expect(container.querySelector('[data-testid="withdraw-from"]')!.textContent).toContain(WHO)
  })

  it("retries a failed address check from the amount step", async () => {
    const rescreen = vi.fn()
    await render(withdrawal(true, rescreen))

    await act(async () => (retry() as HTMLElement).click())

    expect(rescreen).toHaveBeenCalledOnce()
  })

  it("offers no retry while the check has not failed", async () => {
    await render(withdrawal(false, vi.fn()))

    expect(retry()).toBeNull()
  })

  it("offers Standard alone at the burn's standard ETA, with Fast off as not available", async () => {
    await render(withdrawal(false, vi.fn()), { standardSeconds: 2_640 })

    const card = (id: string) =>
      container.querySelector<HTMLButtonElement>(`[data-testid="withdraw-speed-${id}"]`)!
    expect(card("fast").disabled).toBe(true)
    expect(card("fast").textContent).toContain(speedCopy.unavailable)
    expect(card("standard").getAttribute("aria-checked")).toBe("true")
    expect(card("standard").textContent).toContain(etaLabel(2_640))
  })

  it("keeps Continue off while the address is checked, saying why only once it is pressed", async () => {
    const button = () =>
      container.querySelector<HTMLButtonElement>('[data-testid="withdraw-amount-continue"]')!
    const says = () => container.textContent?.includes(sheetCopy.address.checking)
    await render(typed("answered", { checking: true }))
    expect(button().disabled).toBe(true)
    expect(says()).toBe(false)

    await act(async () => (button().parentElement as HTMLElement).click())
    expect(says()).toBe(true)

    await render(typed("answered", { checking: false }))
    expect(button().disabled).toBe(false)
    expect(says()).toBe(false)
  })

  it.each([
    ["over the balance", { problemLine: "You have 0.5 ETH. Enter a lower amount." }],
    ["to a blocked address", { addressLine: sheetCopy.address.blocked }],
    [
      "to an address the check failed on",
      { addressLine: sheetCopy.address.unchecked, screenFailed: true },
    ],
  ])("shows no fee while an amount %s has no quote to wait for", async (_, over) => {
    await render(typed("idle", over))

    expect(feeNote().text).toBeUndefined()
  })

  it("shimmers the fee only while the typed amount is quoted, over the last fee once there is one", async () => {
    await render(typed("waiting"))
    expect(feeNote().loading).toBe(true)

    await render(typed("answered"))
    expect(feeNote()).toEqual({ text: FEE, loading: false })

    await render(typed("waiting", { lastFee: FEE }))
    expect(feeNote()).toEqual({ text: FEE, loading: true })
  })

  it("lists the fees behind the review's info button", async () => {
    const rows = [
      { label: sheetCopy.feeBreakdown.network, value: "0.0004 ETH ($1.37)" },
      { label: sheetCopy.feeBreakdown.protocol, value: "0.0001 ETH ($0.34)" },
    ]
    await render(
      typed("answered", {
        phase: "review",
        fee: { label: sheetCopy.fee, value: FEE, rows },
        flow: { back: () => {} },
        priced: () => FEE,
      }),
    )

    expect(container.querySelector('[data-testid="withdraw-fee-info"]')).not.toBeNull()
  })

  it("names Standard and its ETA as the review's speed", async () => {
    const review = {
      phase: "review",
      fee: { label: sheetCopy.fee, value: FEE },
      flow: { back: () => {} },
      priced: () => FEE,
    }
    await render(typed("answered", review), { standardSeconds: 2_640 })

    expect(container.textContent).toContain(flowCopy.review.speedLabel)
    expect(container.textContent).toContain(
      fmt(flowCopy.review.speed, { speed: flowCopy.review.standard, eta: etaLabel(2_640) }),
    )
  })
})
