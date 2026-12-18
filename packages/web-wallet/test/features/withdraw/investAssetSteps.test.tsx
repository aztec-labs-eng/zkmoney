/**
 * The withdraw flow's amount step for an investing asset: its speed, and what it offers when the
 * Ethereum address check fails. The withdrawal it shows is a fake with only the fields the step
 * reads.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import sheetCopy from "@obsidion/wallet-features/withdraw/investWithdraw.copy"
import copy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { etaLabel } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import type { WithdrawalEta } from "@obsidion/front-core/headless"
import { InvestAssetSteps } from "../../../src/ui/withdraw/WithdrawFlow/InvestAssetSteps/InvestAssetSteps"
import type { InvestWithdrawal } from "../../../src/ui/withdraw/useInvestWithdraw"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const ADDRESS = `0x${"dd".repeat(20)}`

/** A form whose address check `screenFailed` says failed, retried through `rescreen`. */
const withdrawal = (screenFailed: boolean, rescreen: () => void) =>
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
  } as unknown as InvestWithdrawal)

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
          to={{ who: ADDRESS, name: ADDRESS, address: ADDRESS }}
          network={{ chainId: 1, name: "Ethereum" }}
          onClose={() => {}}
        />,
      ),
    )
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

  it("offers Standard alone at the burn's standard ETA, with Fast off as coming soon", async () => {
    await render(withdrawal(false, vi.fn()), { standardSeconds: 2_640 })

    const card = (id: string) =>
      container.querySelector<HTMLButtonElement>(`[data-testid="withdraw-speed-${id}"]`)!
    expect(card("fast").disabled).toBe(true)
    expect(card("fast").textContent).toContain(copy.source.fastSoon)
    expect(card("standard").getAttribute("aria-checked")).toBe("true")
    expect(card("standard").textContent).toContain(etaLabel(2_640))
  })
})
