import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { CardInfo } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

/** Replaces the card: a new number on the same vault. */
export function ReplacePanel({
  flow,
  card,
  onClose,
}: {
  flow: CardFlow
  card: CardInfo
  onClose: () => void
}) {
  const ui = useStore(flow.state)
  return (
    <div className={styles.stack} data-testid="card-replace">
      <PanelHeader title={copy.replace.title} onBack={onClose} />
      <p>{fmt(copy.replace.stops, { last4: card.last4 })}</p>
      <p className={styles.muted}>{copy.replace.same}</p>
      <p className={styles.muted}>{copy.replace.refunds}</p>
      {ui.done === "replaced" && <p>{copy.replace.done}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={ui.busy === "replace" ? copy.replace.working : copy.replace.confirm}
        buttonStyle="danger"
        isLoading={ui.busy === "replace"}
        onClick={() => void flow.replace(card.cardId)}
        testId="card-replace-confirm"
      />
    </div>
  )
}
