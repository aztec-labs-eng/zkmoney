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
