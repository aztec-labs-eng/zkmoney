import { ActivityListRow } from "@obsidion/web-ds"
import type {
  HoldingPrice,
  MoveRecord,
  MoveState,
  SavingsAccount,
  SavingsMoveEta,
} from "@obsidion/front-core"
import { savingsMoveRow } from "@obsidion/wallet-features/flows/savings/savingsMoveRow"
import { rowTimestamp } from "../../parts/format"
import copy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import styles from "./SavingsMoveRow.module.css"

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
  price?: HoldingPrice
  into?: HoldingPrice
  eta?: SavingsMoveEta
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
