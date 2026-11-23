import type { ReactNode } from "react"
import styles from "./Segment.module.css"

/** A row of choices, one of them picked. */
export function Segments({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.segments} role="radiogroup" aria-label={label}>
      {children}
    </div>
  )
}

/** One choice in {@link Segments}. */
export function Segment({
  on,
  pick,
  children,
}: {
  on: boolean
  pick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`zkm-btn-reset ${styles.segment}`}
      data-on={on || undefined}
      onClick={pick}
    >
      {children}
    </button>
  )
}
