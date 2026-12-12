import { describe, expect, it } from "vitest"
import type { CardOverview } from "@obsidion/front-core/headless"
import copy from "../../src/card/CardScreen.copy"
import {
  declineText,
  selectCard,
  selectFunds,
  selectHistory,
  selectStage,
} from "../../src/card/cardView"

const vault = { address: "0xv", availableCents: "1500", creditCents: "20", holds: [] }

describe("card stage", () => {
  it("walks from the application to an active card", () => {
    expect(selectStage(undefined)).toBe("apply")
    expect(selectStage({ application: { status: "pending" }, cards: [], transactions: [] })).toBe(
      "applying",
    )
    expect(selectStage({ application: { status: "refused" }, cards: [], transactions: [] })).toBe(
      "refused",
    )
    expect(selectStage({ application: { status: "approved" }, cards: [], transactions: [] })).toBe(
      "setup",
    )
    const issuing: CardOverview = {
      application: { status: "approved" },
      cards: [{ id: "c", status: "issue_pending" }],
      vault,
      transactions: [],
    }
    expect(selectStage(issuing)).toBe("setup")
    const active: CardOverview = { ...issuing, cards: [{ id: "c", status: "active" }] }
    expect(selectStage(active)).toBe("active")
    expect(selectStage({ ...active, cards: [{ id: "c", status: "locked" }] })).toBe("locked")
  })

  it("skips a cancelled card", () => {
    const o: CardOverview = {
      cards: [
        { id: "a", status: "cancelled" },
        { id: "b", status: "active" },
      ],
      transactions: [],
    }
    expect(selectCard(o)?.id).toBe("b")
  })
})

describe("funds and history", () => {
  it("sums the held amounts and keeps them listed with their reasons", () => {
    const funds = selectFunds({
      cards: [],
      transactions: [],
      vault: {
        ...vault,
        holds: [
          { cents: "300", reason: "authorization", merchant: "Cafe" },
          { cents: "50", reason: "exit" },
        ],
      },
    })
    expect(funds).toMatchObject({ availableCents: 1500n, creditCents: 20n, heldCents: 350n })
    expect(funds.held.map((h) => copy.funds.reasons[h.reason])).toEqual([
      copy.funds.reasons.authorization,
      copy.funds.reasons.exit,
    ])
  })

  it("lists the newest transaction first", () => {
    const tx = (id: string, at: string) => ({
      id,
      cardId: "c",
      status: "cleared" as const,
      amountCents: "1",
      merchant: "m",
      at,
    })
    const history = selectHistory({
      cards: [],
      transactions: [tx("old", "2026-01-01"), tx("new", "2026-02-01")],
    })
    expect(history.map((t) => t.id)).toEqual(["new", "old"])
  })

  it("words a decline reason, and passes an unknown one on", () => {
    expect(declineText("insufficient_funds", copy.decline)).toBe(copy.decline.insufficientFunds)
    expect(declineText("card_not_active", copy.decline)).toBe(copy.decline.cardLocked)
    expect(declineText("odd_reason", copy.decline)).toBe("odd_reason")
    expect(declineText(undefined, copy.decline)).toBeUndefined()
  })
})
