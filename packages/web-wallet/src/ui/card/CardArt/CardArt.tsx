import { maskedCard } from "@obsidion/wallet-features/card/cardFormat"
import copy from "./CardArt.copy"
import styles from "./CardArt.module.css"

/** The virtual card as the Paper design draws it: dark, with blurred color blobs. */
export function CardArt({ last4, locked = false }: { last4: string; locked?: boolean }) {
  return (
    <div className={styles.art}>
      <span className={`${styles.blob} ${styles.b1}`} />
      <span className={`${styles.blob} ${styles.b2}`} />
      <span className={`${styles.blob} ${styles.b3}`} />
      <span className={`${styles.blob} ${styles.b4}`} />
      {locked && <span className={styles.pill}>{copy.locked}</span>}
      <div className={styles.body}>
        <span className={styles.brand}>{copy.brand}</span>
        <span className={styles.pan}>{maskedCard(last4)}</span>
        <span className={styles.foot}>
          <span className={styles.virtual}>{copy.virtual}</span>
          <span className={styles.network}>{copy.network}</span>
        </span>
      </div>
    </div>
  )
}
