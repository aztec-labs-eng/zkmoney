import { expect, it } from "vitest"
import { cardTransactions } from "../../src/card/cardHistory"
it("keeps postings under one purchase and preserves the original card for late credits", () => {
  const row = {
    id: "purchase-1",
    card_id: "old-card",
    created_at: "2026-12-18T12:00:00Z",
    decision: "approve" as const,
    posting_id: "posting-1",
    direction: "debit" as const,
    amount_token: "1000",
    finalized_paid: "500",
    status: "partial",
  }
  const view = cardTransactions({
    transactions: [
      row,
      { ...row, posting_id: "posting-2", direction: "credit", finalized_paid: "1000" },
    ],
  })
  expect(view).toHaveLength(1)
  expect(view[0]?.cardId).toBe("old-card")
  expect(view[0]?.postings.map((posting) => posting.direction)).toEqual(["debit", "credit"])
})

it.each([
  ["decline", "card", null, "declined", false],
  ["approve", "card", null, "approved", true],
  [null, null, "credit", "credit", false],
  [null, "card", null, "unknown", false],
] as const)(
  "preserves the history meaning for %s and %s",
  (decision, card_id, direction, kind, postingPending) => {
    const [entry] = cardTransactions({
      transactions: [
        {
          id: "entry",
          card_id,
          decision,
          created_at: "2026-12-18",
          posting_id: direction ? "posting" : null,
          direction,
          amount_token: direction ? "100" : null,
          finalized_paid: direction ? "0" : null,
          status: null,
        },
      ],
    })
    expect(entry).toMatchObject({ kind, postingPending })
  },
)
