import { Spinner } from "@obsidion/web-ds"
import copy from "../pots.copy"
import styles from "./PotConfirming.module.css"

/** Marks a part of the pot that waits on a transaction this page sent. */
export function PotConfirming() {
  return (
    <span className={styles.confirming} data-testid="pot-confirming">
      <Spinner size={12} />
      {copy.confirming}
    </span>
  )
}
