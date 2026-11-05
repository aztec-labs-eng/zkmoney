import type { HoldingValue } from "@obsidion/front-core/holdings"
import { usdAtomicFloor } from "../../../ui/format"
import copy from "./HoldingLines.copy"
import styles from "./HoldingLines.module.css"

/** Under the Savings balance, when more than one holding is held: what each is worth. */
export function HoldingLines({ lines }: { lines: readonly HoldingValue[] }) {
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
