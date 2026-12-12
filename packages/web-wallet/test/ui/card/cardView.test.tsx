/** The card section's view: each setup step, then the working card's figures and controls. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CardRow, VaultFigures } from "@obsidion/front-core/headless"
import { INITIAL_CARD_STATE, type CardState } from "@obsidion/wallet-features/flows/card/cardTransition"
import { CardView } from "../../../src/ui/card/CardScreen/CardView"
import { uiRoot } from "../../support/uiRoot"

const U = 10n ** 18n

// The glass of the buttons measures itself.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

let host: HTMLDivElement
let root: Root
const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (id: string) => act(() => void find(id)?.click())
const flow = () => ({
  refresh: vi.fn(async () => {}),
  apply: vi.fn(async () => {}),
  next: vi.fn(async () => {}),
  lock: vi.fn(async () => {}),
  unlock: vi.fn(async () => {}),
  fund: vi.fn(async () => {}),
  withdrawNow: vi.fn(async () => {}),
  requestWithdrawal: vi.fn(async () => {}),
  executeWithdrawal: vi.fn(async () => {}),
  setCaps: vi.fn(async () => {}),
  replaceCard: vi.fn(async () => {}),
  recover: vi.fn(async () => {}),
  showDetails: vi.fn(async () => {}),
  hideDetails: vi.fn(),
  dismiss: vi.fn(),
})
const render = (state: CardState, f = flow(), nowSeconds = 1000) => {
  act(() => root.render(<CardView state={state} flow={f} nowSeconds={nowSeconds} />))
  return f
}

const card = (over: Partial<CardRow> = {}): CardRow => ({
  card_id: "card-1",
  status: "active",
  provider_target: "active",
  provider_applied: "active",
  issued_at: "2026-12-01",
  registration: "registered",
  vault: "0xva17",
  locked: false,
  ...over,
})

const figures: VaultFigures = {
  vault: "0xva17",
  depositedUnits: String(100n * U),
  cardCreditUnits: String(5n * U),
  availableToWithdrawUnits: String(60n * U),
  availableToSpendUnits: String(105n * U),
  pendingPurchases: [],
  heldReasons: [{ reason: "pending_purchases", amount: String(3n * U) }],
  depositsBecomeAvailable: [],
  updatedAt: "now",
}

const ready = (over: Partial<CardState> = {}): CardState => ({
  ...INITIAL_CARD_STATE,
  phase: "ready",
  facts: { application: "approved", cards: [card()], vaultCreated: true },
  figures,
  vault: {
    address: "0xva17",
    deposits: 100n * U,
    credit: 5n * U,
    caps: { perTx: 50n * U, perDay: 200n * U },
    requests: [{ amount: 7n * U, due: 500n }],
    cards: [],
  },
  ...over,
})

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = uiRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("CardView", () => {
  it("shows the loading and the failed load", () => {
    render(INITIAL_CARD_STATE)
    expect(find("card-loading")).not.toBeNull()
    const f = render({ ...INITIAL_CARD_STATE, phase: "failed" })
    expect(find("card-failed")).not.toBeNull()
    act(() => host.querySelector<HTMLElement>('[data-testid="card-failed"] button')?.click())
    expect(f.refresh).toHaveBeenCalledTimes(1)
  })

  it("asks for the disclosures before it sends an application", () => {
    const f = render({
      ...INITIAL_CARD_STATE,
      phase: "ready",
      facts: { application: "none", cards: [], vaultCreated: false },
    })
    expect(find("card-step-apply")).not.toBeNull()
    const apply = find("card-apply")
    expect(apply?.hasAttribute("disabled") || apply?.getAttribute("aria-disabled") === "true").toBe(true)
    act(() => find("card-accept")?.click())
    click("card-apply")
    expect(f.apply).toHaveBeenCalledTimes(1)
    expect(f.apply.mock.calls[0]?.[1]).toBe(true)
  })

  it.each([
    ["pending", [], false, "card-step-applicationPending"],
    ["denied", [], false, "card-step-applicationDenied"],
    ["approved", [], false, "card-step-issue"],
    ["approved", [card({ registration: null })], false, "card-step-createVault"],
    ["approved", [card({ registration: "pending" })], true, "card-step-register"],
  ] as const)("shows the %s setup step", (application, cards, vaultCreated, id) => {
    render({
      ...INITIAL_CARD_STATE,
      phase: "ready",
      facts: { application, cards: [...cards], vaultCreated },
    })
    expect(find(id)).not.toBeNull()
  })

  it("moves the setup on with the next command", () => {
    const f = render({
      ...INITIAL_CARD_STATE,
      phase: "ready",
      facts: { application: "approved", cards: [], vaultCreated: false },
    })
    click("card-next")
    expect(f.next).toHaveBeenCalledTimes(1)
  })

  it("shows the balances, the held funds and the requests of a working card", () => {
    render(ready())
    expect(find("card-balances")?.textContent).toContain("$105.00")
    expect(find("card-balances")?.textContent).toContain("$60.00")
    expect(find("card-balances")?.textContent).toContain("Held for pending purchases")
    const requests = host.querySelectorAll('[data-testid="card-request"]')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.textContent).toContain("$7.00")
  })

  it("takes the funds of a request that is due, and not before", () => {
    const f = render(ready(), flow(), 1000)
    const take = host.querySelector<HTMLButtonElement>('[data-testid="card-request"] button')
    expect(take?.disabled).toBe(false)
    act(() => take?.click())
    expect(f.executeWithdrawal).toHaveBeenCalledTimes(1)
    render(ready(), f, 100)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="card-request"] button')?.disabled).toBe(true)
  })

  it("locks an active card and unlocks a locked one", () => {
    const f = render(ready())
    click("card-lock")
    expect(f.lock).toHaveBeenCalledWith("card-1")
    render(ready({ facts: { application: "approved", cards: [card({ locked: true })], vaultCreated: true } }), f)
    click("card-lock")
    expect(f.unlock).toHaveBeenCalledWith("card-1")
  })

  it("shows the card details while they are open", () => {
    render(ready({ secrets: { pan: "4111111111111111", cvc: "123" } }))
    expect(find("card-secrets")?.textContent).toContain("4111 1111 1111 1111")
  })

  it("shows a failure and a command in progress", () => {
    render(ready({ failure: { kind: "amount" }, busy: "fund" }))
    expect(find("card-error")?.textContent).toContain("Enter an amount")
    expect(find("card-busy")?.textContent).toContain("Adding funds")
  })

  it("searches the chain for the account's Vaults and lists what it finds", () => {
    const f = render(ready({ found: [{ index: 0, address: "0x" + "ab".repeat(32) }] }))
    expect(host.querySelectorAll('[data-testid="card-found"]')).toHaveLength(1)
    click("card-recover")
    expect(f.recover).toHaveBeenCalledTimes(1)
  })
})
