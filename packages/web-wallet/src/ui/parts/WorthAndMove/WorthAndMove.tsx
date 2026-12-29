import type { PercentMove } from "@obsidion/wallet-features/flows/invest/investView"
import { fmt } from "../../../lib/fmt"
import copy from "./WorthAndMove.copy"
import styles from "./WorthAndMove.module.css"

/** A worth over its day's move, as an asset's row and the Accounts row show them. */
export function WorthAndMove({ worth, move }: { worth: string; move?: PercentMove }) {
  return (
    <span className={styles.worth}>
      <span>{worth}</span>
      {move && move.direction !== "flat" && (
        <span className={styles[move.direction]}>{fmt(copy.move[move.direction], move)}</span>
      )}
    </span>
  )
}
