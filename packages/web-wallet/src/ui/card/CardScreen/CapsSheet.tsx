import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import type { VaultSummary } from "@obsidion/front-core"
import { sheets, setup } from "@obsidion/wallet-features/card/card.copy"
import { capsView } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Modal } from "../../parts/Modal"
import { parseCardAmount } from "../amount"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/** The Vault's spending limits. A change applies after the Vault's delay, and shows as pending. */
export function CapsSheet({
  card,
  vault,
  summary,
  now,
  onClose,
}: {
  card: CardPart
  vault: string
  summary: VaultSummary
  now: number
  onClose: () => void
}) {
  const [perTxn, setPerTxn] = useState("")
  const [perDay, setPerDay] = useState("")
  const action = useCardAction()
  const view = capsView(summary, now)
  const txn = parseCardAmount(perTxn)
  const day = parseCardAmount(perDay)
  return (
    <Modal title={sheets.capsTitle} onClose={onClose}>
      <div className={styles.sheet}>
        <span data-testid="card-caps-now">{view.now}</span>
        {view.pending && (
          <span className={styles.muted} data-testid="card-caps-pending">
            {view.pending}
          </span>
        )}
        <TextField label={setup.perTxn} value={perTxn} onChange={setPerTxn} inputMode="decimal" />
        <TextField label={setup.perDay} value={perDay} onChange={setPerDay} inputMode="decimal" />
        <span className={styles.muted}>{sheets.capsHint}</span>
        {action.error && <span className={styles.error}>{action.error}</span>}
        <PrimaryGradientButton
          title={sheets.capsButton}
          isDisabled={txn === undefined || day === undefined}
          isLoading={action.busy}
          testId="card-caps-confirm"
          onClick={() =>
            txn !== undefined &&
            day !== undefined &&
            void action.run(async () => {
              await card.commands.setCaps(vault, txn, day)
              onClose()
            })
          }
        />
      </div>
    </Modal>
  )
}
