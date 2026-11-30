import { KeysHead } from "../KeysHead/KeysHead"
import styles from "./KeysLoading.module.css"

/** A1 while the account's keys are read: the head and card at once, the rows when they land. */
export function KeysLoading() {
  return (
    <div className={styles.screen} data-testid="backup-keys-loading">
      <KeysHead />
    </div>
  )
}
