import { ActivityListRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { selectMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord } from "@obsidion/front-core/moves"
import { fmt } from "../../../lib/fmt"
import { wallClock } from "../../../lib/clock"
import { useSession } from "../../../session/session"
import { rowTimestamp, usdAtomicFloor } from "../../../ui/format"
import { productOf } from "../moveProduct"
import { moveHolding, moveStatus, moveUsd } from "../moveView"
import copy from "./MoveRow.copy"
import styles from "./MoveRow.module.css"

/**
 * One move as Main or its product's own list sees it: a credit on the side the funds land. The
 * product is the one that shows the move's holding.
 */
export function MoveRow({
  move,
  burn,
  perspective,
  onOpen,
}: {
  move: MoveRecord
  burn?: WithdrawalRecord
  perspective: "main" | "product"
  onOpen: () => void
}) {
  const session = useSession()
  const now = useStore(wallClock)
  const values = { yield: useStore(session.yieldValues), spot: useStore(session.spotValues) }
  const holding = moveHolding(values, move)
  const product = productOf(session.moveProducts, holding?.kind)
  const credit = (move.direction === "in") === (perspective === "product")
  const usd = moveUsd(move, holding?.figure)
  const amount =
    usd === undefined
      ? copy.unknownAmount
      : fmt(credit ? copy.credit : copy.debit, { amount: usdAtomicFloor(usd) })
  return (
    <ActivityListRow
      counterparty={
        perspective === "product" ? copy.label[move.direction] : product.copy.row[move.direction]
      }
      timestamp={fmt(copy.subline, {
        name: holding?.name ?? copy.unnamed,
        time: rowTimestamp(move.startTime),
      })}
      amount={amount}
      statusLabel={moveStatus(move, selectMoveState(move, burn, now), product)}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
