import type { PositionHolding } from "@obsidion/front-core/positions"
import { usdAtomicFloor } from "../../../ui/format"
import copy from "./PositionLines.copy"
import styles from "./PositionLines.module.css"

/** Under the Savings balance, when more than one position is held: what each is worth. */
export function PositionLines({ lines }: { lines: readonly PositionHolding[] }) {
  return (
    <ul className={styles.lines} aria-label={copy.label}>
      {lines.map((line) => (
        <li key={line.featureId}>
          <span>{line.name ?? copy.other}</span>
          <b>{line.usd === undefined ? "—" : usdAtomicFloor(line.usd)}</b>
        </li>
      ))}
    </ul>
  )
}
