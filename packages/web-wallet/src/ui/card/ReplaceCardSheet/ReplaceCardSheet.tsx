import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardVault } from "@obsidion/wallet-features/flows/card/useCard"
import { vaultFigures } from "@obsidion/wallet-features/card/cardView"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import { Modal } from "../../parts/Modal"
import { CheckLine } from "../CardApply/CardApply"
import styles from "../card.module.css"

/** The confirmation of a replacement. It promises only what the services do: the cancel, a new card, a manual move. */
export function ReplaceCardSheet({
  card,
  flow,
  current,
  onClose,
}: {
  card: CardPage
  flow: CardFlow
  current: Card
  onClose: () => void
}) {
  const s = useStore(flow.state)
  const read = useCardVault(card, current.cardId)
  const vault = read.status === "ready" ? read.value : undefined
  const figures = vault?.set ? vaultFigures(vault) : undefined
  const busy = s.busy === "replace" || s.busy === "setUp"
  return (
    <Modal variant="bare" label={copy.replace.heading} onClose={busy ? undefined : onClose}>
      <div className={styles.column} data-testid="card-replace">
        <h3 className={styles.heading} style={{ fontSize: 22 }}>
          {copy.replace.heading}
        </h3>
        <CheckLine>{fmt(copy.replace.stops, { last4: current.last4 })}</CheckLine>
        <CheckLine>{copy.replace.fresh}</CheckLine>
        {figures && (
          <>
            <CheckLine>{fmt(copy.replace.stays, { amount: figures.total })}</CheckLine>
            <CheckLine>{fmt(copy.replace.pending, { amount: figures.held })}</CheckLine>
          </>
        )}
        {s.failure?.task === "replace" && (
          <p className={styles.error} role="alert">
            {errorMessage(s.failure.error)}
          </p>
        )}
        <PrimaryGradientButton
          title={copy.replace.confirm}
          buttonStyle="danger"
          testId="card-replace-confirm"
          isLoading={busy}
          onClick={() => void flow.replace(current)}
        />
        <PrimaryGradientButton
          title={copy.replace.cancel}
          buttonStyle="secondary"
          isDisabled={busy}
          onClick={onClose}
        />
      </div>
    </Modal>
  )
}
