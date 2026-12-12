import { describe, expect, it } from "vitest"
import type { CardOverview, CardView } from "@obsidion/front-core/headless"
import {
  selectCard,
  selectDeclines,
  selectFunds,
  selectHistory,
  selectStage,
} from "../../src/card/cardView"

const vault = {
  address: "0xv",
  available: "1500",
  cardCredit: "20",
  spendPower: "1520",
  depositsFinal: "2000",
  heldForOpenPurchases: "300",
  caps: { perPurchase: "100000", perDay: "250000" },
}
const card = (over: Partial<CardView> = {}): CardView => ({
  id: "c",
  providerCardId: "p",
  status: "active",
  last4: "4242",
  vault: "0xv",
  locked: false,
  providerFrozen: false,
  replaced: false,
  ...over,
})
const overview = (over: Partial<CardOverview> = {}): CardOverview => ({
  account: "0xa",
  application: { status: "approved" },
  cards: [],
  vault: null,
  shortfall: { unpaid: "0" },
  holds: [],
  transactions: [],
  declines: [],
  ...over,
})

describe("card stage", () => {
  it("walks from the application to an active card", () => {
    expect(selectStage(undefined)).toBe("apply")
    expect(selectStage(overview({ application: null }))).toBe("apply")
    expect(selectStage(overview({ application: { status: "pending" } }))).toBe("applying")
    expect(selectStage(overview({ application: { status: "rejected" } }))).toBe("refused")
    expect(selectStage(overview())).toBe("setup")
    const issuing = overview({ cards: [card({ status: "issue_pending" })], vault })
    expect(selectStage(issuing)).toBe("setup")
    expect(selectStage(overview({ cards: [card()] }))).toBe("setup")
    const active = overview({ cards: [card()], vault })
    expect(selectStage(active)).toBe("active")
    expect(
      selectStage(overview({ cards: [card({ status: "locked", locked: true })], vault })),
    ).toBe("locked")
  })

  it("skips a cancelled card", () => {
    const o = overview({ cards: [card({ id: "a", status: "cancelled" }), card({ id: "b" })] })
    expect(selectCard(o)?.id).toBe("b")
  })
})

describe("funds and history", () => {
  it("shows each open purchase's hold, with its merchant, and the totals", () => {
    const funds = selectFunds(
      overview({
        vault,
        shortfall: { unpaid: "40" },
        holds: [
          {
            provider_txn_id: "t1",
            card_id: "c",
            authorized: "300",
            reserved: "350",
            cleared: "50",
            authorized_at: "x",
          },
        ],
        transactions: [
          {
            provider_txn_id: "t1",
            card_id: "c",
            kind: "spend",
            status: "pending",
            authorized_amount: "300",
            cleared_amount: "0",
            refunded_amount: "0",
            authorized_at: "2026-02-01",
            merchant: "Cafe",
          },
        ],
      }),
    )
    expect(funds).toMatchObject({
      availableCents: 1500n,
      creditCents: 20n,
      spendPowerCents: 1520n,
      heldCents: 300n,
      unpaidCents: 40n,
    })
    expect(funds.held).toEqual([{ txnId: "t1", cents: 300n, merchant: "Cafe" }])
  })

  it("lists the newest transaction first, with the cleared amount when there is one", () => {
    const tx = (id: string, at: string, cleared: string) => ({
      provider_txn_id: id,
      card_id: "c",
      kind: "spend",
      status: "cleared",
      authorized_amount: "9",
      cleared_amount: cleared,
      refunded_amount: "0",
      authorized_at: at,
      merchant: "m",
    })
    const history = selectHistory(
      overview({ transactions: [tx("old", "2026-01-01", "5"), tx("new", "2026-02-01", "0")] }),
    )
    expect(history.map((t) => [t.id, t.cents])).toEqual([
      ["new", 9n],
      ["old", 5n],
    ])
  })

  it("lists the declines newest first with the Card API's explanation", () => {
    const decline = (at: string, explanation: string) => ({
      at,
      amount: "1",
      reason: "r",
      explanation,
    })
    const declines = selectDeclines(
      overview({ declines: [decline("2026-01-01", "a"), decline("2026-02-01", "b")] }),
    )
    expect(declines.map((d) => d.explanation)).toEqual(["b", "a"])
  })
})
