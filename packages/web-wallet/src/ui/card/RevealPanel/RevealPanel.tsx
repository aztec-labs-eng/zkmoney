import { DetailRows, PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { CardInfo } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { errorMessage } from "../../../errors/catalog"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

/** The card number, expiry and code. They decrypt on this device and hide when the panel closes. */
export function RevealPanel({
  flow,
  card,
  onClose,
}: {
  flow: CardFlow
  card: CardInfo
  onClose: () => void
}) {
  const ui = useStore(flow.state)
  const shown = ui.revealed
  return (
    <div className={styles.stack} data-testid="card-reveal">
      <PanelHeader title={copy.reveal.title} onBack={onClose} />
      {shown ? (
        <>
          <DetailRows
            rows={[
              {
                label: copy.reveal.number,
                value: (
                  <span className={styles.mono}>{shown.pan.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>
                ),
              },
              { label: copy.reveal.expiry, value: shown.expiry },
              { label: copy.reveal.cvv, value: shown.cvv },
            ]}
          />
          <PrimaryGradientButton
            title={copy.reveal.hide}
            buttonStyle="secondary"
            onClick={flow.hideDetails}
          />
        </>
      ) : (
        <PrimaryGradientButton
          title={ui.busy === "reveal" ? copy.reveal.loading : copy.reveal.show}
          isLoading={ui.busy === "reveal"}
          onClick={() => void flow.reveal(card.cardId)}
          testId="card-reveal-show"
        />
      )}
      <p className={styles.muted}>{copy.reveal.note}</p>
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
    </div>
  )
}
