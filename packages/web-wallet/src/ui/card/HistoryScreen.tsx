import copy from "@obsidion/wallet-features/card/card.copy"
import { historyRows } from "@obsidion/wallet-features/card/cardView"
import type { HistoryItem } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import { messageOf, useCard } from "./CardProvider"
import { CardScreen, ErrorNote } from "./cardParts"
import styles from "./card.module.css"

type Loaded =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; items: HistoryItem[] }

/** The card's history: status, amount, merchant and, for a decline, the reason in plain words (UFR 8-10). */
export function HistoryScreen() {
  const { port } = useCard()
  const [state, setState] = useState<Loaded>({ status: "loading" })
  useEffect(() => {
    let live = true
    port.history().then(
      (items) => live && setState({ status: "ready", items }),
      (error: unknown) => live && setState({ status: "failed", message: messageOf(error) }),
    )
    return () => {
      live = false
    }
  }, [port])

  return (
    <CardScreen title={copy.history.title}>
      {state.status === "loading" && <p>{copy.loading}</p>}
      {state.status === "failed" && <ErrorNote message={state.message} />}
      {state.status === "ready" && state.items.length === 0 && (
        <p data-testid="card-history-empty">{copy.history.empty}</p>
      )}
      {state.status === "ready" && state.items.length > 0 && (
        <div className={styles.history} data-testid="card-history">
          {historyRows(state.items).map((row) => (
            <div key={row.id} className={styles.item} data-testid={`card-history-${row.id}`}>
              <span>
                {row.merchant} {row.amount}
              </span>
              <span className={styles.label}>
                {row.status}
                {row.unpaid ? ` - ${copy.history.shortfall} ${row.unpaid}` : ""}
              </span>
              {row.reason && <span className={styles.label}>{row.reason}</span>}
            </div>
          ))}
        </div>
      )}
    </CardScreen>
  )
}
