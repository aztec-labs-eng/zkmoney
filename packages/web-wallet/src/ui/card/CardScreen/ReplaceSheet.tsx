import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { CardRow, VaultSummary } from "@obsidion/front-core"
import { fmt } from "@obsidion/wallet-features/fmt"
import { sheets } from "@obsidion/wallet-features/card/card.copy"
import { usdUnits } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Modal } from "../../parts/Modal"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/** Replacing or cancelling the card: the old card stops for good, the Vault and its funds stay. */
export function ReplaceSheet({
  card,
  cardRow,
  summary,
  onClose,
}: {
  card: CardPart
  cardRow: CardRow
  summary: VaultSummary
  onClose: () => void
}) {
  const action = useCardAction()
  return (
    <Modal title={sheets.replaceTitle} onClose={onClose}>
      <div className={styles.sheet}>
        <span>{fmt(sheets.replaceStops, { last4: cardRow.last4 })}</span>
        <span className={styles.muted}>{sheets.replaceNew}</span>
        <span className={styles.muted}>
          {fmt(sheets.replaceMoney, { amount: usdUnits(summary.final) })}
        </span>
        <span className={styles.muted}>
          {fmt(sheets.replacePending, { held: usdUnits(summary.backing) })}
        </span>
        {action.error && <span className={styles.error}>{action.error}</span>}
        <PrimaryGradientButton
          title={sheets.replaceButton}
          isLoading={action.busy}
          testId="card-replace-confirm"
          onClick={() =>
            void action.run(async () => {
              await card.commands.replace(cardRow)
              onClose()
            })
          }
        />
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sheets.cancelCard}
          isDisabled={action.busy}
          testId="card-cancel-confirm"
          onClick={() =>
            void action.run(async () => {
              await card.commands.cancel(cardRow)
              onClose()
            })
          }
        />
        <PrimaryGradientButton buttonStyle="plain" title={sheets.cancelButton} onClick={onClose} />
      </div>
    </Modal>
  )
}
