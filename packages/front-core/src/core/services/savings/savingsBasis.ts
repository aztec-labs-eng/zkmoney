/**
 * The average-cost basis of the Savings position, replayed from its move records in order: a
 * claimed move in adds the value its shares landed at; a mined move out removes basis in
 * proportion to the shares it burned. Known only when every counted move in carries its landed
 * value and the replay lands on the shares actually held; shares that arrived any other way leave
 * the basis unknown rather than wrong.
 */
import type { WithdrawalRecord } from "../bridge/types"
import type { SavingsMoveRecord } from "./types"

/** The burn's phases before its shares have left the position. */
const UNMINED: ReadonlySet<WithdrawalRecord["phase"]> = new Set(["submitting", "failed"])

export function savingsCostBasis(
  moves: SavingsMoveRecord[],
  burns: ReadonlyMap<string, WithdrawalRecord>,
  sharesHeld: bigint,
): bigint | undefined {
  let basis = 0n
  let shares = 0n
  for (const move of [...moves].sort((a, b) => a.startTime - b.startTime)) {
    if (move.direction === "in") {
      if (!move.deposit?.claimed) continue
      if (move.landedValue === undefined) return undefined
      shares += BigInt(move.deposit.amount)
      basis += BigInt(move.landedValue)
    } else {
      const burn = burns.get(move.withdrawalLocalId)
      if (burn && UNMINED.has(burn.phase)) continue
      const out = BigInt(move.amount)
      if (out > shares) return undefined
      basis -= shares === 0n ? 0n : (basis * out) / shares
      shares -= out
    }
  }
  return shares === sharesHeld ? basis : undefined
}
