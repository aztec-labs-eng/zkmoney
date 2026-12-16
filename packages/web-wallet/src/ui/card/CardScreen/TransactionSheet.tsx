import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { CardRow, CardTransaction } from "@obsidion/front-core"
import { detail, sheets } from "@obsidion/wallet-features/card/card.copy"
import { transactionDetail, transactionRow } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Modal } from "../../parts/Modal"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/**
 * One purchase: its date, status, amounts and, for a decline, the reason in plain words. A dispute
 * is not offered yet. The user can report an unauthorized purchase, which locks the card.
 */
export function TransactionSheet({
  card,
  tx,
  cardRow,
  now,
  onClose,
}: {
  card: CardPart
  tx: CardTransaction
  cardRow: CardRow | undefined
  now: number
  onClose: () => void
}) {
  const action = useCardAction()
  const row = transactionRow(tx, now)
  return (
    <Modal title={row.title} onClose={onClose}>
      <div className={styles.sheet}>
        <span className={styles.amount} data-tone={row.tone}>
          {row.amount}
        </span>
        <div className={styles.lines}>
          {transactionDetail(tx, cardRow).map(({ label, value }) => (
            <div key={`${label}:${value}`} className={styles.line}>
              <span className={styles.muted}>{label}</span>
              <span>{value}</span>
            </div>
          ))}
        </div>
        {cardRow && tx.status !== "declined" && (
          <>
            <span className={styles.muted}>{sheets.reportFraudBody}</span>
            <PrimaryGradientButton
              buttonStyle="secondary"
              title={sheets.reportFraud}
              isLoading={action.busy}
              testId="card-report-fraud"
              onClick={() =>
                void action.run(async () => {
                  await card.commands.reportFraud(cardRow)
                  onClose()
                })
              }
            />
          </>
        )}
        <span className={styles.muted} data-testid="card-dispute-unavailable">
          {detail.reportProblem}: {sheets.notAvailable}
        </span>
        {action.error && <span className={styles.error}>{action.error}</span>}
      </div>
    </Modal>
  )
}
