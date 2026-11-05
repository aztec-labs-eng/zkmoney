import { ActivityListRow } from "@obsidion/web-ds"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { fmt } from "../../../../lib/fmt"
import { rowTimestamp, usdAtomicFloor } from "../../../../ui/format"
import type { SavingsAccount } from "../../AccountSwitcher"
import {
  escrowMoveFigure,
  escrowMoveStatus,
  recoveredTo,
  useEscrowSharePrice,
} from "../escrowMoveView"
import copy from "./EscrowMoveRow.copy"
import styles from "./EscrowMoveRow.module.css"

/**
 * One Sky escrow move as the account `perspective` sees it: a credit on the side the funds land.
 * The time is when the user moved, the same on every device.
 */
export function EscrowMoveRow({
  move,
  burn,
  perspective,
  onOpen,
}: {
  move: SavingsMoveRecord
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  onOpen: () => void
}) {
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = escrowMoveFigure(move, perspective, useEscrowSharePrice())
  const amount =
    figure === undefined
      ? copy.unknownAmount
      : fmt(credit ? copy.credit : copy.debit, { amount: usdAtomicFloor(figure) })
  return (
    <ActivityListRow
      counterparty={copy.label[perspective][move.direction]}
      timestamp={fmt(copy.subline, {
        note: recoveredTo(move) ?? copy.route[move.direction],
        time: rowTimestamp(move.startTime),
      })}
      amount={amount}
      statusLabel={escrowMoveStatus(move, burn)}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
