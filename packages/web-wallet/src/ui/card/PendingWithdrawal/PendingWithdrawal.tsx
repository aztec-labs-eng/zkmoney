import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { CardVaultState } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardWithdrawal } from "@obsidion/wallet-features/flows/card/useCard"
import { vaultFigures } from "@obsidion/wallet-features/card/cardView"
import { formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useSession } from "../../../session/session"
import styles from "../card.module.css"

/**
 * The vault's requested withdrawal: the time its delay ends, then the button that moves it. Nothing
 * when the vault has no request.
 */
export function PendingWithdrawal({
  flow,
  cardId,
  vault,
}: {
  flow: CardFlow
  cardId: string
  vault: CardVaultState | undefined
}) {
  const s = useStore(flow.state)
  const withdrawal = useCardWithdrawal(vault, useSession().page.wallClock)
  if (!withdrawal) return null
  const amount = vaultFigures({ available: withdrawal.amount, held: 0n }).available
  return (
    <div className={styles.column} data-testid="card-withdrawal">
      <p className={styles.small}>
        {withdrawal.due
          ? fmt(copy.withdrawal.ready, { amount })
          : fmt(copy.withdrawal.waiting, {
              amount,
              time: formatTimeLabel(withdrawal.withdrawableAt),
            })}
      </p>
      {withdrawal.due && (
        <PrimaryGradientButton
          title={fmt(copy.withdrawal.finish, { amount })}
          buttonStyle="secondary"
          testId="card-withdrawal-finish"
          isLoading={s.busy === "withdraw"}
          onClick={() => void flow.withdraw(cardId, withdrawal.amount)}
        />
      )}
    </div>
  )
}
