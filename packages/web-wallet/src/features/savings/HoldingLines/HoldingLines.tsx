import type { HoldingValue } from "@obsidion/front-core/holdings"
import { tokenAtomic, usdAtomicFloor } from "../../../ui/format"
import copy from "./HoldingLines.copy"
import styles from "./HoldingLines.module.css"

/** What `line` holds in its spot base's unit; undefined on Main's or before its figure is read. */
const inBase = (line: HoldingValue) =>
  line.baseHolding && line.assets !== undefined && line.figure && line.symbol
    ? tokenAtomic(line.assets, line.figure.asset.decimals, line.symbol)
    : undefined

/** Under the Savings balance, when more than one holding is held: what each is worth. */
export function HoldingLines({ lines }: { lines: readonly HoldingValue[] }) {
  return (
    <ul className={styles.lines} aria-label={copy.label}>
      {lines.map((line) => {
        const usd = line.usd === undefined ? "—" : usdAtomicFloor(line.usd)
        const base = inBase(line)
        return (
          <li key={line.featureId}>
            <span>{line.name ?? copy.other}</span>
            <span className={styles.value}>
              <b>{base ?? usd}</b>
              {base && <small>{usd}</small>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
