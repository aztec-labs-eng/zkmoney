import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { holder } from "@obsidion/wallet-features/card/card.copy"
import { holderView } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Warning } from "../../parts/Warning"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/**
 * Shows when the Vault's cardholder is another account, as after a passkey change gave this account
 * a new address. The recovery key, derived from the account secret, moves the Vault here.
 */
export function HolderBanner({ card, vault, now }: { card: CardPart; vault: string; now: number }) {
  const state = useStore(card.cardholder(vault))
  const account = useStore(card.host.account ?? NO_ACCOUNT)
  const action = useCardAction()
  if (state.status !== "ready" || account.status !== "ready") return null
  const view = holderView(state.value, account.value.getAddress().toString(), now)
  if (!view.elsewhere) return null
  return (
    <Warning tone="warning" title={holder.otherTitle} expanded testId="card-holder-banner">
      <span className={styles.muted}>{holder.otherBody}</span>
      {view.pendingLine ? (
        <span className={styles.muted}>{view.pendingLine}</span>
      ) : (
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={holder.recoverButton}
          isLoading={action.busy}
          testId="card-recover"
          onClick={() => void action.run(() => card.commands.recover(vault))}
        />
      )}
      {action.error && <span className={styles.error}>{action.error}</span>}
    </Warning>
  )
}

const NO_ACCOUNT = { get: () => ({ status: "pending" as const }), subscribe: () => () => {} }
