import { ActivityListRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { selectMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord } from "@obsidion/front-core/moves"
import { fmt } from "../../../lib/fmt"
import { wallClock } from "../../../lib/clock"
import { useSession } from "../../../session/session"
import { rowTimestamp, usdAtomicFloor } from "../../../ui/format"
import type { SavingsAccount } from "../AccountSwitcher"
import { moveHolding, moveStatus, moveUsd } from "../moveView"
import copy from "./MoveRow.copy"
import styles from "./MoveRow.module.css"

/** One move as the account `perspective` sees it: a credit on the side the funds land. */
export function MoveRow({
  move,
  burn,
  perspective,
  onOpen,
}: {
  move: MoveRecord
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  onOpen: () => void
}) {
  const session = useSession()
  const now = useStore(wallClock)
  const values = { yield: useStore(session.yieldValues), spot: useStore(session.spotValues) }
  const holding = moveHolding(values, move)
  const kind = holding?.kind ?? "yield"
  const credit = (move.direction === "in") === (perspective === "savings")
  const usd = moveUsd(move, holding?.figure)
  const amount =
    usd === undefined
      ? copy.unknownAmount
      : fmt(credit ? copy.credit : copy.debit, { amount: usdAtomicFloor(usd) })
  return (
    <ActivityListRow
      counterparty={
        perspective === "savings"
          ? copy.label.savings[move.direction]
          : copy.label.main[kind][move.direction]
      }
      timestamp={fmt(copy.subline, {
        name: holding?.name ?? copy.unnamed,
        time: rowTimestamp(move.startTime),
      })}
      amount={amount}
      statusLabel={moveStatus(move, selectMoveState(move, burn, now), kind)}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
