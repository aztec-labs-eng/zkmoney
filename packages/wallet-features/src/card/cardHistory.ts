import type { CardHistorySnapshot } from "@obsidion/front-core/headless"
export interface CardTransactionView {
  id: string
  kind: "approved" | "declined" | "credit" | "unknown"
  postingPending: boolean
  cardId: string | null | undefined
  createdAt: string
  decision: "approve" | "decline" | null | undefined
  postings: CardHistorySnapshot["transactions"]
}
/** One purchase keeps all its immutable postings and original card association. */
export function cardTransactions(history: CardHistorySnapshot): CardTransactionView[] {
  const grouped = new Map<string, CardTransactionView>()
  for (const row of history.transactions) {
    let transaction = grouped.get(row.id)
    if (!transaction) {
      transaction = {
        id: row.id,
        kind: "unknown",
        postingPending: false,
        cardId: row.card_id,
        createdAt: row.created_at,
        decision: row.decision,
        postings: [],
      }
      grouped.set(row.id, transaction)
    }
    if (row.posting_id !== null) transaction.postings.push(row)
  }
  return [...grouped.values()].map((entry) => ({
    ...entry,
    kind:
      entry.decision === "decline"
        ? ("declined" as const)
        : entry.decision === "approve"
        ? ("approved" as const)
        : entry.cardId == null &&
          entry.postings.length > 0 &&
          entry.postings.every((posting) => posting.direction === "credit")
        ? ("credit" as const)
        : ("unknown" as const),
    postingPending: entry.decision === "approve" && entry.postings.length === 0,
  }))
}
