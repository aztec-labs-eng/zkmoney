import { ActivityListRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { PositionMoveRecord } from "@obsidion/front-core/positions"
import { fmt } from "../../../lib/fmt"
import { wallClock } from "../../../lib/clock"
import { useSession } from "../../../session/session"
import { rowTimestamp, usdAtomicFloor } from "../../../ui/format"
import type { SavingsAccount } from "../AccountSwitcher"
import {
  movePosition,
  positionMoveState,
  positionMoveStatus,
  positionMoveUsd,
} from "../positionMoveView"
import copy from "./PositionMoveRow.copy"
import styles from "./PositionMoveRow.module.css"

/** One vault move as the account `perspective` sees it: a credit on the side the funds land. */
export function PositionMoveRow({
  move,
  burn,
  perspective,
  onOpen,
}: {
  move: PositionMoveRecord
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  onOpen: () => void
}) {
  const now = useStore(wallClock)
  const position = movePosition(useStore(useSession().positionHoldings), move)
  const credit = (move.direction === "in") === (perspective === "savings")
  const usd = positionMoveUsd(move, position?.figure)
  const amount =
    usd === undefined
      ? copy.unknownAmount
      : fmt(credit ? copy.credit : copy.debit, { amount: usdAtomicFloor(usd) })
  return (
    <ActivityListRow
      counterparty={copy.label[perspective][move.direction]}
      timestamp={fmt(copy.subline, {
        name: position?.name ?? copy.unnamed,
        time: rowTimestamp(move.startTime),
      })}
      amount={amount}
      statusLabel={positionMoveStatus(move, positionMoveState(move, burn, now))}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
