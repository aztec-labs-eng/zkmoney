import { ActivityListRow, type StatusLabel } from "@obsidion/web-ds"
import {
  WITHDRAWAL_PHASE_COPY,
  savingsMoveLabel,
  savingsValue,
  type SavingsMoveEta,
  type SavingsMoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { rowTimestamp, usdAtomic } from "../../ui/format"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import type { SavingsAccount } from "./AccountSwitcher"
import { savingsEtaCopy } from "./savingsMoveTiming"

const LABEL: Record<SavingsAccount, Record<SavingsMoveRecord["direction"], string>> = {
  main: { in: "To Savings", out: "From Savings" },
  savings: { in: "From Main", out: "To Main" },
}

export const isSavingsMoveSettled = (move: SavingsMoveRecord, burn?: WithdrawalRecord) =>
  !!move.deposit?.claimed || burn?.phase === "failed"

/** The burn's phases a withdrawal calls "Releasing to Ethereum"; a move calls them by its destination. */
const RELEASING: ReadonlySet<WithdrawalRecord["phase"]> = new Set([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

/** The burn's leg while it is in flight, then the wait for the deposit's claim; nothing once claimed. */
export function savingsMoveStatus(
  move: SavingsMoveRecord,
  burn?: WithdrawalRecord,
): StatusLabel | undefined {
  if (burn?.phase === "failed") return "Failed"
  if (move.deposit?.claimed) return undefined
  if (burn && burn.phase !== "done") {
    if (RELEASING.has(burn.phase)) return savingsMoveLabel(move.direction)
    return (WITHDRAWAL_PHASE_COPY[burn.phase].pill as StatusLabel | undefined) ?? "Pending"
  }
  return "Crediting"
}

/**
 * The dollars a row shows for a move, as `perspective` sees it. sUSDS shares are priced at the
 * vault's share price, never shown as a count; a figure with no price yet is unknown. Once the
 * deposit is found, the credit is what landed; before, the quote's figures.
 */
export function savingsMoveFigure(
  move: SavingsMoveRecord,
  perspective: SavingsAccount,
  sharePrice?: bigint,
): bigint | undefined {
  const into = move.direction === "in"
  const credit = into === (perspective === "savings")
  const priced = (shares: string) =>
    sharePrice === undefined ? undefined : savingsValue(BigInt(shares), sharePrice)
  const quoted = (figure?: string) => (figure === undefined ? undefined : BigInt(figure))
  if (credit && move.deposit) {
    return into ? priced(move.deposit.amount) ?? quoted(move.net) : BigInt(move.deposit.amount)
  }
  const fallback = into ? BigInt(move.amount) : priced(move.amount)
  return quoted(credit ? move.net : move.value) ?? fallback
}

/** One move as the account `perspective` sees it: a credit on the side the funds land. */
export function SavingsMoveRow({
  move,
  burn,
  perspective,
  sharePrice,
  eta,
  onOpen,
  onCheckAgain,
}: {
  move: SavingsMoveRecord
  /** The burn's record, for its leg and a failure. */
  burn?: WithdrawalRecord
  perspective: SavingsAccount
  /** The vault's share price, once the position has been read. */
  sharePrice?: bigint
  /** How long the move still takes, while it is in flight. */
  eta?: SavingsMoveEta
  onOpen: () => void
  /** Runs a settle pass now; offered once the burn is released and the deposit is not yet claimed. */
  onCheckAgain?: () => void
}) {
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = savingsMoveFigure(move, perspective, sharePrice)
  const status = savingsMoveStatus(move, burn)
  const notes = [
    ...(eta && status && status !== "Failed" ? [savingsEtaCopy(eta)] : []),
    ...(status === "Crediting" && move.lastCheck
      ? [`Last check ${rowTimestamp(move.lastCheck.at)}: ${move.lastCheck.message}`]
      : []),
  ]
  const row = (
    <ActivityListRow
      counterparty={LABEL[perspective][move.direction]}
      timestamp={`${move.direction === "in" ? "Main → Savings" : "Savings → Main"} · ${rowTimestamp(
        move.endTime ?? move.startTime,
      )}`}
      amount={figure === undefined ? "—" : `${credit ? "+" : "-"}${usdAtomic(figure)}`}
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
  if (notes.length === 0) return row
  return (
    <div className="ww-move">
      {row}
      {notes.map((note) => (
        <small key={note} className="ww-move__note">
          {note}
        </small>
      ))}
    </div>
  )
}

/** The Savings feed: one row per move, as Savings sees it. */
export function savingsMoveEntries(
  moves: SavingsMoveRecord[],
  burns: Map<string, WithdrawalRecord>,
  onOpen: (withdrawalLocalId: string) => void,
  onCheckAgain?: () => void,
  sharePrice?: bigint,
  etaFor?: (move: SavingsMoveRecord, burn?: WithdrawalRecord) => SavingsMoveEta | undefined,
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
          sharePrice={sharePrice}
          eta={etaFor?.(move, burn)}
          onOpen={() => onOpen(move.withdrawalLocalId)}
          onCheckAgain={onCheckAgain}
        />
      ),
    }
  })
}
