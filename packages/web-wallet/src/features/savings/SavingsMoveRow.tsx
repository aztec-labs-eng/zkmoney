import { ActivityListRow, type StatusLabel } from "@obsidion/web-ds"
import {
  WITHDRAWAL_PHASE_COPY,
  type SavingsMoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { rowTimestamp, usdAtomic } from "../../ui/format"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import type { SavingsAccount } from "./AccountSwitcher"

const LABEL: Record<SavingsAccount, Record<SavingsMoveRecord["direction"], string>> = {
  main: { in: "Moved to Savings", out: "Moved from Savings" },
  savings: { in: "Moved from Main", out: "Moved to Main" },
}

export const isSavingsMoveSettled = (move: SavingsMoveRecord, burn?: WithdrawalRecord) =>
  !!move.deposit?.claimed || burn?.phase === "failed"

/** The burn's leg while it is in flight, then the wait for the deposit's claim; nothing once claimed. */
export function savingsMoveStatus(
  move: SavingsMoveRecord,
  burn?: WithdrawalRecord,
): StatusLabel | undefined {
  if (burn?.phase === "failed") return "Failed"
  if (move.deposit?.claimed) return undefined
  if (burn && burn.phase !== "done") {
    return (WITHDRAWAL_PHASE_COPY[burn.phase].pill as StatusLabel | undefined) ?? "Pending"
  }
  return "Crediting"
}

/** One move as the account `perspective` sees it: a credit on the side the funds land. */
export function SavingsMoveRow({
  move,
  burn,
  perspective,
  onOpen,
  onCheckAgain,
}: {
  move: SavingsMoveRecord
  /** The burn's record, for its leg and a failure. */
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  onOpen: () => void
  /** Runs a settle pass now; offered once the burn is released and the deposit is not yet claimed. */
  onCheckAgain?: () => void
}) {
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = credit ? move.net ?? move.amount : move.value ?? move.amount
  const status = savingsMoveStatus(move, burn)
  return (
    <ActivityListRow
      counterparty={LABEL[perspective][move.direction]}
      counterpartyBadge={move.direction === "in" ? "Main → Savings" : "Savings → Main"}
      timestamp={rowTimestamp(move.endTime ?? move.startTime)}
      amount={`${credit ? "+" : "-"}${usdAtomic(BigInt(figure))}`}
      statusLabel={status}
      avatarIcon="earn"
      onClick={onOpen}
      ariaLabel="Open move details"
      actions={
        status === "Crediting" && onCheckAgain
          ? [{ title: "Check again", onClick: onCheckAgain }]
          : []
      }
    />
  )
}

/** The Savings feed: one row per move, as Savings sees it. */
export function savingsMoveEntries(
  moves: SavingsMoveRecord[],
  burns: Map<string, WithdrawalRecord>,
  onOpen: (withdrawalLocalId: string) => void,
  onCheckAgain?: () => void,
): ActivityEntry[] {
  return moves.map((move) => {
    const burn = burns.get(move.withdrawalLocalId)
    return {
      id: move.withdrawalLocalId,
      ts: move.startTime,
      direction: move.direction,
      pending: !isSavingsMoveSettled(move, burn),
      node: (
        <SavingsMoveRow
          key={move.withdrawalLocalId}
          move={move}
          burn={burn}
          perspective="savings"
          onOpen={() => onOpen(move.withdrawalLocalId)}
          onCheckAgain={onCheckAgain}
        />
      ),
    }
  })
}
