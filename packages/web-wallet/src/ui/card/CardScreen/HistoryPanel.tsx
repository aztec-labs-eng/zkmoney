import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardContext } from "@obsidion/wallet-features/card/cardContext"
import { dollars } from "./dollars"
import localCopy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

/** The card's purchases and the declines the Authorizer recorded, newest first. */
export function HistoryPanel({ context }: { context: CardContext }) {
  const history = useStore(context.queries.history)
  if (history.status !== "ready") return null
  const { transactions, declines } = history.value
  return (
    <section className={styles.section} data-testid="card-history">
      <h2 className={styles.title}>{copy.history.title}</h2>
      {transactions.length === 0 && declines.length === 0 && (
        <p className={styles.note}>{localCopy.noHistory}</p>
      )}
      <ul className={styles.history}>
        {transactions.map((t) => (
          <li key={t.provider_txn_id} className={styles.historyRow}>
            <span>{new Date(t.auth_time).toLocaleDateString()}</span>
            <span>{dollars(t.cleared ?? t.amount)}</span>
          </li>
        ))}
        {declines.map((d) => (
          <li key={`${d.provider_txn_id}-d`} className={`${styles.historyRow} ${styles.declined}`}>
            <span>
              {copy.history.declined} · {d.reason}
            </span>
            <span>{dollars(d.amount)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
