import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CardController, CardViewState } from "../../src/card/cardController"
import type { CardView } from "../../src/card/cardApi"
import { screenState, type CardSnapshot } from "../../src/card/cardState"
import copy from "../../src/ui/card/CardScreen/CardScreen.copy"
import { CardView as CardViewComponent } from "../../src/ui/card/CardScreen/CardView"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// The liquid-glass buttons watch their size.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const card: CardView = {
  id: "c1",
  status: "active",
  last4: "4821",
  userLocked: false,
  registered: true,
  vault: "0xv",
  cardHash: "0xh",
  issuedAt: 1,
}
const snapshot = (patch: Partial<CardSnapshot> = {}): CardSnapshot => ({
  registered: true,
  application: { status: "approved" },
  cards: [card],
  vault: {
    vault: "0xv",
    deposits: "450000000000000000000",
    finalDeposits: "450000000000000000000",
    available: "412600000000000000000",
    cardCredit: "12000000000000000000",
    shortfall: "0",
    pending: "37400000000000000000",
    caps: { perTxn: "1", perDay: "2" },
    withdrawBlockers: [],
  },
  transactions: [
    { id: "t1", merchant: "Taqueria", amount: "37400000000000000000", kind: "purchase", status: "pending", at: 1_800_000_000, cardLast4: "4821" },
    { id: "t2", merchant: "Uber", amount: "12000000000000000000", kind: "refund", status: "settled", at: 1_800_000_000, cardLast4: "4821" },
  ],
  withdrawals: [],
  pending: [],
  now: 1_800_000_000,
  ...patch,
})

function controllerStub(): CardController {
  const noop = vi.fn(async () => {})
  return {
    state: { get: () => ({}) as CardViewState, subscribe: () => () => {} },
    load: noop,
    apply: noop,
    issueCard: noop,
    registerCard: noop,
    fund: noop,
    withdraw: noop,
    requestExit: noop,
    completeExit: noop,
    setCaps: noop,
    setLocked: noop,
    replaceCard: noop,
    showDetails: noop,
    hideDetails: vi.fn(),
    refresh: noop,
  }
}

async function show(snap: CardSnapshot, extra: Partial<CardViewState> = {}, c = controllerStub()) {
  const state: CardViewState = {
    status: "ready",
    screen: screenState(snap),
    snapshot: snap,
    vaultIndex: 0,
    ...extra,
  }
  await act(async () => root.render(<CardViewComponent state={state} controller={c} nowMs={1_800_000_000_000} />))
  return c
}
const byId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe("card tab screens", () => {
  it("shows the apply screen and applies with the typed country", async () => {
    const c = controllerStub()
    await show(snapshot({ registered: false, application: { status: "none" } }), {}, c)
    expect(byId("card-apply")).not.toBeNull()
    expect(container.textContent).toContain(copy.apply.heading)
    const input = container.querySelector("input")!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "mx")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => (byId("card-apply") as HTMLButtonElement).click())
    expect(c.apply).toHaveBeenCalledWith("MX")
  })

  it("shows the pending and denied applications", async () => {
    await show(snapshot({ application: { status: "pending" } }))
    expect(container.textContent).toContain(copy.pending.heading)
    await show(snapshot({ application: { status: "denied" } }))
    expect(container.textContent).toContain(copy.denied.heading)
  })

  it.each([
    ["create-card", (): Partial<CardSnapshot> => ({ cards: [] }), "card-create"],
    [
      "register-card",
      (): Partial<CardSnapshot> => ({ cards: [{ ...card, registered: false }] }),
      "card-register",
    ],
  ])("shows the %s setup step with its one action", async (_n, patch, testId) => {
    await show(snapshot(patch()))
    expect(byId(testId)).not.toBeNull()
  })

  it("shows the funding step when the vault is empty", async () => {
    const snap = snapshot({ transactions: [] })
    snap.vault = { ...snap.vault!, deposits: "0", finalDeposits: "0" }
    await show(snap)
    expect(byId("card-fund-submit")).not.toBeNull()
  })

  it("shows the balance, refunds and transactions on the card screen", async () => {
    await show(snapshot())
    expect(byId("card-available")!.textContent).toBe("$412.60")
    expect(container.textContent).toContain("12.00")
    expect(container.querySelectorAll('[data-testid="card-tx"]').length).toBe(2)
    expect(byId("card-sim")).toBeNull()
  })

  it("shows an unpaid shortfall as a warning", async () => {
    const snap = snapshot()
    snap.vault = { ...snap.vault!, shortfall: "5000000000000000000" }
    await show(snap)
    expect(container.textContent).toContain("5.00")
  })

  it("locks the card through the switch", async () => {
    const c = await show(snapshot())
    const toggle = container.querySelector('[role="switch"]') as HTMLButtonElement
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    await act(async () => toggle.click())
    expect(c.setLocked).toHaveBeenCalledWith(true)
  })

  it("shows a locked card as on", async () => {
    await show(snapshot({ cards: [{ ...card, userLocked: true }] }))
    expect(container.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("true")
  })

  it("shows the card number, expiry and CVV only while the session details are held", async () => {
    await show(snapshot())
    expect(byId("card-details")).toBeNull()
    await show(snapshot(), { details: { pan: "4111111111111111", cvc: "123", expiryMonth: "08", expiryYear: "2029" } })
    expect(byId("card-details")!.textContent).toContain("4111 1111 1111 1111")
    expect(byId("card-details")!.textContent).toContain("123")
  })

  it("shows the waiting withdrawal and the independent exit with its state", async () => {
    await show(
      snapshot({
        withdrawals: [{ id: "w", requestId: "r", amount: "50000000000000000000", status: "reserved" }],
        pending: [{ kind: "exit", effectiveAt: 1_800_090_000, amount: 7_000_000_000_000_000_000n, exitIndex: 0 }],
      }),
    )
    expect(container.textContent).toContain(copy.panel.withdrawalWaiting)
    expect(byId("card-complete-exit")).toBeNull()
    await show(
      snapshot({ pending: [{ kind: "exit", effectiveAt: 1_000, amount: 7_000_000_000_000_000_000n, exitIndex: 0 }] }),
    )
    expect(byId("card-complete-exit")).not.toBeNull()
  })

  it("opens the add-funds panel and funds the typed amount", async () => {
    const c = await show(snapshot())
    await act(async () => (byId("card-add-funds") as HTMLButtonElement).click())
    const input = container.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "50")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => (byId("card-fund-submit") as HTMLButtonElement).click())
    expect(c.fund).toHaveBeenCalledWith("50")
  })

  it("shows a failure from the controller", async () => {
    await show(snapshot(), { error: { code: "card.refused" } })
    expect(container.textContent).toContain("card service")
  })
})
