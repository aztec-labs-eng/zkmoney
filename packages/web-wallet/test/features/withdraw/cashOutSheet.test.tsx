/**
 * The cash-out sheet: the user picks the apps buyers pay through and their handle on each, then an
 * amount; the sheet estimates the payout and starts the cash-out, and lists the running ones.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CashOutRecord } from "@obsidion/front-core"
import {
  CashOutSheet,
  cashOutStatus,
  type CashOutSheetProps,
} from "../../../src/features/withdraw/WithdrawCashOutScreen/CashOutSheet"
import copy from "../../../src/features/withdraw/WithdrawCashOutScreen/WithdrawCashOutScreen.copy"
import { CASH_OUT_APPS, MIN_CASH_OUT_DAI } from "../../../src/features/peer/peerCash"
import { fmt } from "../../../src/lib/fmt"

const DAI = 10n ** 18n
const ETA = "~1 hour"

const record = (patch: Partial<CashOutRecord>): CashOutRecord => ({
  id: "0xc1",
  index: 0,
  address: "0xc1",
  payouts: [],
  amount: 50n * DAI,
  minUsdc: 0n,
  withdrawal: "w",
  phase: "selling",
  createdAt: 1,
  updatedAt: 1,
  listed: 48_900_000n,
  sold: 20_000_000n,
  ...patch,
})

describe("CashOutSheet", () => {
  let container: HTMLDivElement
  let root: Root
  let props: CashOutSheetProps

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const input = (label: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label='${label}']`)!
  const type = (label: string, value: string) =>
    act(async () => {
      const el = input(label)
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(el, value)
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const click = (el: HTMLElement | null) => act(async () => el!.click())
  const start = () => byTestId("cashout-start") as HTMLButtonElement
  const render = () => act(async () => root.render(<CashOutSheet {...props} />))

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    props = {
      apps: CASH_OUT_APPS,
      balance: 100n * DAI,
      minimum: MIN_CASH_OUT_DAI,
      cashOuts: [],
      listed: (amount) => amount / 10n ** 12n - 1_000_000n,
      estimate: vi.fn(async () => ({ receive: 49.9, stale: false, eta: ETA })),
      start: vi.fn(async (_a, _p, onStage) => onStage("proving")),
      stop: vi.fn(),
      onClose: vi.fn(),
    }
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("offers only the apps Peer Cash takes without an identity check", async () => {
    await render()
    const offered = Array.from(byTestId("cashout-apps")!.querySelectorAll("b")).map(
      (b) => b.textContent,
    )
    expect(offered).toEqual(CASH_OUT_APPS.map((app) => app.name))
    expect(offered).not.toContain("Wise")
    expect(offered).not.toContain("Venmo")
  })

  it("starts a cash-out once each picked app has a handle and the amount fits", async () => {
    await render()
    await click(byTestId("cashout-app-revolut"))
    await click(byTestId("cashout-app-cashapp"))
    await type("Amount", "50")
    expect(start().disabled).toBe(true)
    await type("Revolut", "alice1")
    await type("Cash App", "$alice")
    expect(start().disabled).toBe(false)
    expect(props.estimate).toHaveBeenLastCalledWith(49_000_000n, "revolut", "USD")
    const facts = byTestId("cashout-facts")!.textContent
    expect(facts).toContain(fmt(copy.receiveValue, { amount: "49.90", currency: "USD" }))
    expect(facts).toContain(ETA)
    await click(start())
    expect(props.start).toHaveBeenCalledWith(
      50n * DAI,
      [
        { platform: "revolut", currencies: ["USD", "EUR", "GBP"], payee: "alice1" },
        { platform: "cashapp", currencies: ["USD"], payee: "$alice" },
      ],
      expect.any(Function),
    )
    expect(container.textContent).toContain(copy.started)
  })

  it("refuses an amount under the minimum or over the balance", async () => {
    await render()
    await click(byTestId("cashout-app-zelle"))
    await type("Zelle", "a@b.co")
    await type("Amount", "5")
    expect(start().disabled).toBe(true)
    await type("Amount", "500")
    expect(container.textContent).toContain(copy.overBalance)
    expect(start().disabled).toBe(true)
  })

  it("says the cash-out did not start when it fails", async () => {
    props.start = vi.fn(async () => {
      throw new Error("nope")
    })
    await render()
    await click(byTestId("cashout-app-chime"))
    await type("Chime", "$al")
    await type("Amount", "20")
    await click(start())
    expect(container.textContent).toContain(copy.failed)
  })

  it("lists running cash-outs and stops a sale on request", async () => {
    props.cashOuts = [record({}), record({ id: "0xc2", phase: "minting" })]
    await render()
    const list = byTestId("cashout-list")!
    expect(list.textContent).toContain(cashOutStatus(props.cashOuts[0]!))
    expect(list.textContent).toContain(copy.phase.minting)
    await click(
      Array.from(list.querySelectorAll("button")).find((b) => b.textContent === copy.stop)!,
    )
    expect(props.stop).toHaveBeenCalledWith("0xc1")
  })
})
