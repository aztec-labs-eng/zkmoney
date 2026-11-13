import { ActivityListRow, type StatusLabel } from "@obsidion/web-ds"
import {
  savingsMoveLabel,
  type HoldingPrice,
  type MoveRecord,
  type MoveState,
  type SavingsMoveEta,
} from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import { rowTimestamp, shortL1Addr, usdAtomicFloor } from "../../../ui/format"
import type { SavingsAccount } from "../AccountSwitcher/AccountSwitcher"
import shared from "../savingsMove.copy"
import { savingsMoveFigure, savingsMoveStatus, type SavingsMoveStatus } from "../savingsMove"
import { savingsEtaCopy } from "../savingsMoveTiming"
import copy from "./SavingsMoveRow.copy"
import styles from "./SavingsMoveRow.module.css"

function statusLabel(status: SavingsMoveStatus, direction: MoveRecord["direction"]): StatusLabel {
  switch (status.kind) {
    case "stranded":
      return copy.stranded
    case "failed":
      return shared.failed
    case "recovered":
      return shared.recovered
    case "delayed":
      return shared.delayed
    case "moving":
      return savingsMoveLabel(direction)
  }
}

/**
 * One move as the account `perspective` sees it: a credit on the side the funds land. The time is
 * when the user moved (a rebuilt move's burn time from chain), the same on every device.
 */
export function SavingsMoveRow({
  move,
  state,
  perspective,
  dated = false,
  price,
  eta,
  onOpen,
}: {
  move: MoveRecord
  state: MoveState
  perspective: SavingsAccount
  /** Leaves the date and time off. A route or a delay still shows. */
  dated?: boolean
  /** The move's holding, once priced. */
  price?: HoldingPrice
  /** How long the move still takes, while it is in flight. */
  eta?: SavingsMoveEta
  onOpen: () => void
}) {
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = savingsMoveFigure(move, perspective, price)
  const status = savingsMoveStatus(move, state)
  // The pill names the route or the delay, so the subline carries the time left or the cause.
  const note = move.recoveredTo
    ? fmt(shared.recoveredTo, { address: shortL1Addr(move.recoveredTo) })
    : status?.kind === "delayed"
    ? copy.delay[status.reason]
    : eta && status?.kind === "moving"
    ? savingsEtaCopy(eta)
    : undefined
  const line = note ?? copy.route[move.direction]
  return (
    <ActivityListRow
      counterparty={copy.counterparty[perspective][move.direction]}
      timestamp={dated ? line : `${line} · ${rowTimestamp(move.startTime)}`}
      amount={
        figure === undefined ? copy.noFigure : `${credit ? "+" : "-"}${usdAtomicFloor(figure)}`
      }
      statusLabel={status && statusLabel(status, move.direction)}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
