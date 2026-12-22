import { StepTracker, type TrackerStep } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import copy from "./MoveSteps.copy"
import styles from "./MoveSteps.module.css"

export type MoveStepRow = Pick<TrackerStep, "label" | "state" | "detail">

export function approvalsLeft(left: number | undefined, upper = false): string {
  if (left === undefined || left <= 0) return ""
  if (upper) return fmt(copy.left.upTo, { count: left })
  return left === 1 ? copy.left.one : fmt(copy.left.count, { count: left })
}

export function MoveSteps({
  caption,
  header = "",
  rows,
  warning,
  note,
}: {
  caption: string
  header?: string
  rows: readonly MoveStepRow[]
  warning?: string
  note?: string
}) {
  return (
    <div className={styles.steps}>
      <StepTracker label={caption} progress={header} steps={[...rows]} />
      {warning && (
        <p className={styles.warning} role="alert">
          {warning}
        </p>
      )}
      {note && <p className={`ww-sheet__note ${styles.note}`}>{note}</p>}
    </div>
  )
}
