import { ActivityListRow } from "@zkmoney/design-system"
import type {
  HoldingPrice,
  MoveRecord,
  MoveState,
  SavingsAccount,
  SavingsMoveEta,
} from "@zkmoney/front-core"
import { savingsMoveRow } from "@zkmoney/wallet-features/flows/savings/savingsMoveRow"
import { rowTimestamp } from "../../parts/format"
import copy from "@zkmoney/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import styles from "./SavingsMoveRow.module.css"

/**
 * One move as the account `perspective` sees it, in the words `savingsMoveRow` composes. The time
 * is when the user moved (a rebuilt move's burn time from chain), the same on every device.
 */
export function SavingsMoveRow({
  move,
  state,
  perspective,
  price,
  into,
  eta,
  now,
  onOpen,
}: {
  move: MoveRecord
  state: MoveState
  perspective: SavingsAccount
  /** The move's holding, once priced. */
  price?: HoldingPrice
  /** A swap's destination, once priced. */
  into?: HoldingPrice
  /** How long the move still takes, while it is in flight. */
  eta?: SavingsMoveEta
  /** Which day reads as today. */
  now: number
  onOpen: () => void
}) {
  const row = savingsMoveRow({ move, state, perspective, price, into, eta })
  return (
    <ActivityListRow
      counterparty={row.title}
      timestamp={`${row.detail} · ${rowTimestamp(move.startTime, now)}`}
      amount={row.amount}
      statusLabel={row.status}
      avatarIcon="earn"
      className={styles.row}
      onClick={onOpen}
      ariaLabel={copy.open}
    />
  )
}
