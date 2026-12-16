import type { CardState } from "@obsidion/wallet-features/card/cardView"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import styles from "./CardScreen.module.css"

/** The card's face: its brand and number, greyed while it cannot spend. */
export function CardArt({ last4, state }: { last4: string; state: CardState }) {
  const off = state === "locked" || state === "cancelled" || state === "exitLocked"
  return (
    <div className={styles.cardArt} data-state={off ? "locked" : state} data-testid="card-art">
      <span className={styles.cardBrand}>{copy.brand}</span>
      <div className={styles.cardFoot}>
        <span className={styles.cardNumber}>{fmt(copy.number, { last4 })}</span>
        <div className={styles.cardMeta}>
          <span>{state === "locked" ? copy.locked.toUpperCase() : copy.virtual}</span>
          <span>{copy.network}</span>
        </div>
      </div>
    </div>
  )
}
