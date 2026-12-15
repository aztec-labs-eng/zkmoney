import { BackButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import styles from "./CardScreen.module.css"

/** A panel's title with its back button. */
export function PanelHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className={styles.row}>
      <BackButton label={copy.back} onClick={onBack} />
      <h2 className={styles.title}>{title}</h2>
      <span />
    </div>
  )
}
