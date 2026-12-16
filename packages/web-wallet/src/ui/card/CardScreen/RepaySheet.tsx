import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { VaultSummary } from "@obsidion/front-core"
import { fmt } from "@obsidion/wallet-features/fmt"
import { sheets } from "@obsidion/wallet-features/card/card.copy"
import { usdUnits } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Modal } from "../../parts/Modal"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/** Repays the oldest shortfall: a deposit, then the Vault pays the signed record. */
export function RepaySheet({
  card,
  vault,
  summary,
  onClose,
}: {
  card: CardPart
  vault: string
  summary: VaultSummary
  onClose: () => void
}) {
  const action = useCardAction()
  const state = useStore(card.session.shortfalls(vault))
  const [first] = state.status === "ready" ? state.value : []
  return (
    <Modal title={sheets.repayTitle} onClose={onClose}>
      <div className={styles.sheet}>
        {!first ? (
          <span>{sheets.repayNone}</span>
        ) : (
          <>
            <span className={styles.muted}>
              {fmt(sheets.repayBody, { amount: usdUnits(summary.shortfall) })}
            </span>
            {action.error && <span className={styles.error}>{action.error}</span>}
            <PrimaryGradientButton
              title={fmt(sheets.repayButton, { amount: usdUnits(first.amount) })}
              isLoading={action.busy}
              testId="card-repay-confirm"
              onClick={() =>
                void action.run(async () => {
                  await card.commands.repay(vault, first, first.amount)
                  onClose()
                })
              }
            />
          </>
        )}
      </div>
    </Modal>
  )
}
