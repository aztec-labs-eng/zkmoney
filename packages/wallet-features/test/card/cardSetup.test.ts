import { describe, expect, it } from "vitest"
import type { CardRow, VaultFigures } from "@obsidion/front-core/headless"
import {
  parseDollars,
  selectActiveCard,
  selectBalances,
  selectCardStep,
  selectRequests,
  type CardFacts,
} from "../../src/card/cardSetup"

const U = 10n ** 18n

const card = (over: Partial<CardRow> = {}): CardRow => ({
  card_id: "c1",
  status: "active",
  provider_target: "active",
  provider_applied: "active",
  issued_at: "2026-12-01",
  registration: null,
  vault: null,
  locked: false,
  ...over,
})

const facts = (over: Partial<CardFacts> = {}): CardFacts => ({
  application: "approved",
  cards: [],
  vaultCreated: false,
  ...over,
})

describe("selectCardStep", () => {
  it.each([
    [{ application: "unread" as const }, "apply"],
    [{ application: "none" as const }, "apply"],
    [{ application: "pending" as const }, "applicationPending"],
    [{ application: "creating" as const }, "applicationPending"],
    [{ application: "denied" as const }, "applicationDenied"],
    [{}, "issue"],
    [{ cards: [card({ status: "cancelled" })] }, "issue"],
    [{ cards: [card()] }, "createVault"],
    [{ cards: [card()], vaultCreated: true }, "register"],
    [{ cards: [card({ registration: "pending" })], vaultCreated: true }, "register"],
    [{ cards: [card({ registration: "rejected" })], vaultCreated: true }, "register"],
    [{ cards: [card({ registration: "registered" })], vaultCreated: true }, "ready"],
  ])("%j gives %s", (over, step) => {
    expect(selectCardStep(facts(over))).toBe(step)
  })

  it("uses the newest active card", () => {
    const cards = [card({ card_id: "old", status: "cancelled" }), card({ card_id: "new" })]
    expect(selectActiveCard(cards)?.card_id).toBe("new")
  })
})

describe("selectBalances", () => {
  it("shows base units as dollars and counts what is on hold", () => {
    const figures = {
      vault: "0x1",
      depositedUnits: String(100n * U),
      cardCreditUnits: String(5n * U),
      availableToWithdrawUnits: String(60n * U),
      availableToSpendUnits: String(65n * U),
      pendingPurchases: [
        {
          provider_tx_id: "a",
          status: "open",
          backing_units: String(3n * U),
          held_units: "0",
          auth_time_ms: 1,
        },
        {
          provider_tx_id: "b",
          status: "completed",
          backing_units: "0",
          held_units: String(2n * U),
          auth_time_ms: 2,
        },
      ],
      heldReasons: [{ reason: "pending_purchases", amount: String(3n * U) }],
      depositsBecomeAvailable: [],
      updatedAt: "now",
    } satisfies VaultFigures
    expect(selectBalances(figures)).toEqual({
      available: "$65.00",
      credit: "$5.00",
      deposited: "$100.00",
      withdrawable: "$60.00",
      pending: { count: 2, held: "$5.00" },
      held: [{ reason: "pending_purchases", amount: "$3.00" }],
    })
  })
})

describe("selectRequests", () => {
  it("sorts requests by due time and marks the ones that are due", () => {
    const rows = selectRequests(
      [
        { amount: 2n * U, due: 2000n },
        { amount: 1n * U, due: 500n },
      ],
      1000,
    )
    expect(rows).toEqual([
      { amount: "$1.00", due: 500, ready: true },
      { amount: "$2.00", due: 2000, ready: false },
    ])
  })
})

describe("parseDollars", () => {
  it.each([
    ["25", 25n * U],
    ["$25.5", 25n * U + U / 2n],
    ["1,250.07", 1250n * U + 7n * (U / 100n)],
    ["0.01", U / 100n],
  ])("reads %s", (text, amount) => {
    expect(parseDollars(text)).toBe(amount)
  })

  it.each(["", "abc", "1.234", "-5", "1e3", "1..2"])("refuses %j", (text) => {
    expect(parseDollars(text)).toBeUndefined()
  })
})
