import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { historyRows } from "@obsidion/wallet-features/card/cardView"
import { openLoadFlow } from "@obsidion/wallet-features/flows/card/loadFlow"
import { useScreenFlow } from "../parts/useScreenFlow"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote } from "./cardParts"
import styles from "./card.module.css"

/** The card's history: status, amount, merchant and, for a decline, the reason in plain words (UFR 8-10). */
export function HistoryScreen() {
  const { port } = useCard()
  const flow = useScreenFlow({ port }, (latest) => openLoadFlow(() => latest().port.history()))
  const state = useStore(flow.state)

  return (
    <CardScreen title={copy.history.title}>
      {state.status === "loading" && <p>{copy.loading}</p>}
      {state.status === "failed" && <ErrorNote message={state.words} />}
      {state.status === "ready" && state.value.length === 0 && (
        <p data-testid="card-history-empty">{copy.history.empty}</p>
      )}
      {state.status === "ready" && state.value.length > 0 && (
        <div className={styles.history} data-testid="card-history">
          {historyRows(state.value).map((row) => (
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
