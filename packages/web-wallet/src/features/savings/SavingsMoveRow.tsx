import { ActivityListRow } from "@obsidion/web-ds"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { rowTimestamp, usdAtomic } from "../../ui/format"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import type { SavingsAccount } from "./AccountSwitcher"

const LABEL: Record<SavingsAccount, Record<SavingsMoveRecord["direction"], string>> = {
  main: { in: "Moved to Savings", out: "Moved from Savings" },
  savings: { in: "Moved from Main", out: "Moved to Main" },
}

export const isSavingsMoveSettled = (move: SavingsMoveRecord, burn?: WithdrawalRecord) =>
  !!move.deposit?.claimed || burn?.phase === "failed"

/** One move as the account `perspective` sees it: a credit on the side the funds land. */
export function SavingsMoveRow({
  move,
  burn,
  perspective,
  onOpen,
}: {
  move: SavingsMoveRecord
  /** The burn's record, for a failure. */
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  onOpen: () => void
}) {
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = credit ? move.net ?? move.amount : move.value ?? move.amount
  return (
    <ActivityListRow
      counterparty={LABEL[perspective][move.direction]}
      counterpartyBadge={move.direction === "in" ? "Main → Savings" : "Savings → Main"}
      timestamp={rowTimestamp(move.endTime ?? move.startTime)}
      amount={`${credit ? "+" : "-"}${usdAtomic(BigInt(figure))}`}
      statusLabel={
        burn?.phase === "failed" ? "Failed" : move.deposit?.claimed ? undefined : "Pending"
      }
      avatarIcon="earn"
      onClick={onOpen}
      ariaLabel="Open move details"
    />
  )
}

/** The Savings feed: one row per move, as Savings sees it. */
export function savingsMoveEntries(
  moves: SavingsMoveRecord[],
  burns: Map<string, WithdrawalRecord>,
  onOpen: (withdrawalLocalId: string) => void,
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
        />
      ),
    }
  })
}
