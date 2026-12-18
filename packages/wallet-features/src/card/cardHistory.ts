import type { CardHistorySnapshot } from "@obsidion/front-core/headless"
export interface CardTransactionView {
  id: string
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
        cardId: row.card_id,
        createdAt: row.created_at,
        decision: row.decision,
        postings: [],
      }
      grouped.set(row.id, transaction)
    }
    if (row.posting_id !== null) transaction.postings.push(row)
  }
  return [...grouped.values()]
}
