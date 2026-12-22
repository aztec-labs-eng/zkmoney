import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { MoveDeposit, MoveQuote, MoveRecord } from "../moves/moveTransition"

export type LedgerMove = Pick<
  MoveRecord,
  | "id"
  | "holdingId"
  | "intoHoldingId"
  | "direction"
  | "amount"
  | "phase"
  | "assets"
  | "withdrawalLocalId"
  | "startTime"
> & {
  quote?: Pick<MoveQuote, "conversionOut">
  deposit?: Pick<MoveDeposit, "amount" | "at">
}

export type LedgerBurn = Pick<WithdrawalRecord, "phase" | "l2TxHash" | "minedAt" | "startTime">

export interface LedgerExclusion {
  moveId: string
  reason: "noCost" | "burnUnmined"
}

export interface HoldingLedger {
  basis: bigint
  counted: number
  shares: bigint
  excluded: LedgerExclusion[]
}

const UNMINED: ReadonlySet<WithdrawalRecord["phase"]> = new Set(["submitting", "failed"])

export function lineMoves<M extends LedgerMove>(
  moves: readonly M[],
  holdingIds: readonly string[],
): M[] {
  return moves.flatMap((move): M[] => {
    const from = holdingIds.includes(move.holdingId)
    const into = move.intoHoldingId !== undefined && holdingIds.includes(move.intoHoldingId)
    return [...(from ? [move] : []), ...(into ? [{ ...move, direction: "in" as const }] : [])]
  })
}

export function holdingLedger(
  moves: readonly LedgerMove[],
  burns: ReadonlyMap<string, LedgerBurn>,
): HoldingLedger {
  const ledger: HoldingLedger = { basis: 0n, counted: 0, shares: 0n, excluded: [] }
  const burnOf = (move: LedgerMove) =>
    move.withdrawalLocalId === undefined ? undefined : burns.get(move.withdrawalLocalId)
  const movedAt = (move: LedgerMove) => {
    if (move.direction === "in") return move.deposit?.at ?? move.startTime
    const burn = burnOf(move)
    return burn?.minedAt ?? burn?.startTime ?? move.startTime
  }
  const counted = moves.filter((move) => move.phase !== "dropped")
  for (const move of counted.sort((a, b) => movedAt(a) - movedAt(b))) {
    if (move.direction === "in") {
      if (move.phase !== "claimed" || !move.deposit) continue
      ledger.counted += 1
      ledger.shares += move.deposit.amount
      const cost = move.assets ?? move.quote?.conversionOut
      if (cost !== undefined) ledger.basis += cost
      else ledger.excluded.push({ moveId: move.id, reason: "noCost" })
      continue
    }
    const burn = burnOf(move)
    if (burn && UNMINED.has(burn.phase)) {
      if (burn.phase === "submitting" && burn.l2TxHash) {
        ledger.counted += 1
        ledger.excluded.push({ moveId: move.id, reason: "burnUnmined" })
      }
      continue
    }
    ledger.counted += 1
    const before = ledger.shares
    const out = move.amount < before ? move.amount : before
    ledger.basis -= before > 0n ? (ledger.basis * out) / before : ledger.basis
    ledger.shares = before - out
  }
  return ledger
}

export const shareDust = (shareDecimals: number): bigint =>
  10n ** BigInt(Math.max(shareDecimals - 6, 0))

export function holdingEarned(
  ledger: HoldingLedger,
  value: bigint,
  sharesHeld: bigint,
  shareDecimals: number,
): bigint | undefined {
  if (ledger.excluded.length > 0) return undefined
  if (sharesHeld === 0n) return 0n
  const off = ledger.shares > sharesHeld ? ledger.shares - sharesHeld : sharesHeld - ledger.shares
  if (off > shareDust(shareDecimals)) return undefined
  return value - (ledger.basis > 0n ? ledger.basis : 0n)
}

export const holdingEarnedPending = (ledger: HoldingLedger): boolean =>
  ledger.excluded.length > 0 && ledger.excluded.every((e) => e.reason === "burnUnmined")
