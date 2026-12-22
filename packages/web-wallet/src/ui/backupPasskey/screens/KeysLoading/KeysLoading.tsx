import { KeysHead } from "../KeysHead/KeysHead"
import styles from "./KeysLoading.module.css"

export function KeysLoading() {
  return (
    <div className={styles.screen} data-testid="backup-keys-loading">
      <KeysHead />
    </div>
  )
}
