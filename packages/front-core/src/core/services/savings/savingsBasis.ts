/**
 * The average-cost basis of the Savings position, replayed from its move records in order: a
 * claimed move in adds the USDS it put into the vault; a mined move out removes basis in
 * proportion to the shares it burned. Known only when every counted move in can say what it put
 * in and the replay lands on the shares actually held; shares that arrived any other way leave
 * the basis unknown rather than wrong.
 */
import type { WithdrawalRecord } from "../bridge/types"
import type { SavingsMoveRecord } from "./types"

/** The burn's phases before its shares have left the position. */
const UNMINED: ReadonlySet<WithdrawalRecord["phase"]> = new Set(["submitting", "failed"])

/**
 * The USDS a move in put into the vault: what it burned less the source portal's cut, the
 * release tip and the escrow tip. DAI is USDS one for one and both tips are fixed when the escrow
 * is built, so this is the quote's `net`; a move rebuilt from its burn sums the burn's own fields.
 * The destination's cut is zero on both Sky portals.
 */
export function savingsMoveBasis(
  move: Pick<SavingsMoveRecord, "net">,
  burn:
    | Pick<WithdrawalRecord, "rawAmount" | "fpcFundingCut" | "relayerTip" | "skyMove">
    | undefined,
): bigint | undefined {
  if (move.net !== undefined) return BigInt(move.net)
  if (
    !burn?.rawAmount ||
    burn.fpcFundingCut === undefined ||
    burn.relayerTip === undefined ||
    !burn.skyMove
  ) {
    return undefined
  }
  const basis =
    BigInt(burn.rawAmount) -
    BigInt(burn.fpcFundingCut) -
    BigInt(burn.relayerTip) -
    BigInt(burn.skyMove.relayerTip)
  return basis > 0n ? basis : undefined
}

export function savingsCostBasis(
  moves: SavingsMoveRecord[],
  burns: ReadonlyMap<string, WithdrawalRecord>,
  sharesHeld: bigint,
): bigint | undefined {
  let basis = 0n
  let shares = 0n
  for (const move of [...moves].sort((a, b) => a.startTime - b.startTime)) {
    const burn = burns.get(move.withdrawalLocalId)
    if (move.direction === "in") {
      if (!move.deposit?.claimed) continue
      const landed = savingsMoveBasis(move, burn)
      if (landed === undefined) return undefined
      shares += BigInt(move.deposit.amount)
      basis += landed
    } else {
      if (burn && UNMINED.has(burn.phase)) continue
      const out = BigInt(move.amount)
      if (out > shares) return undefined
      basis -= shares === 0n ? 0n : (basis * out) / shares
      shares -= out
    }
  }
  return shares === sharesHeld ? basis : undefined
}
