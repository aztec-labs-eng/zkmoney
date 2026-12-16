import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { fmt } from "@obsidion/wallet-features/fmt"
import { recovery } from "@obsidion/wallet-features/card/card.copy"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import styles from "./CardScreen.module.css"

/** The Vaults this device found from the account secret alone, by walking the indexes. */
export function Recovery({ card }: { card: CardPart }) {
  const state = useStore(card.session.vaults)
  const found = state.status === "ready" ? state.value : []
  return (
    <div className={styles.lines} data-testid="card-recovery">
      <span className={styles.rowTitle}>{recovery.title}</span>
      <span className={styles.muted}>{recovery.body}</span>
      {found.length === 0 ? (
        <span className={styles.muted}>{recovery.none}</span>
      ) : (
        found.map((v) => (
          <span key={v.address} className={styles.muted}>
            {fmt(recovery.line, { index: v.index, address: `${v.address.slice(0, 10)}…` })}
          </span>
        ))
      )}
      <PrimaryGradientButton
        buttonStyle="secondary"
        title={recovery.rescan}
        onClick={() => card.session.vaults.refresh()}
      />
    </div>
  )
}
