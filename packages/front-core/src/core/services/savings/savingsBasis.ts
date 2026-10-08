/**
 * What the Savings position has earned to date, realized and unrealized: its value now, plus what
 * each mined move out was worth when it left, less the USDS each claimed move in put in. A move
 * counts once its shares are in (claimed) or out (burn mined); a failed or unmined burn does not.
 * The vault's own figures from the escrow run come first and the quote's stand in until they are
 * read; a counted move with neither is named and leaves the total unknown, since a missing figure
 * must never count as zero.
 */
import {
  isSavingsMovePending,
  needsVaultFigures,
  vaultKnownUnknown,
} from "../../../oxide/savingsMoves"
import type { WithdrawalRecord } from "../bridge/types"
import type { SavingsMoveRecord } from "./types"

/** The burn's phases before its shares have left the position. */
const UNMINED: ReadonlySet<WithdrawalRecord["phase"]> = new Set(["submitting", "failed"])

/**
 * The USDS a move in put into the vault: the vault's own figure from the escrow run once read, else
 * what the move burned less the source portal's cut, the release tip and the escrow tip. DAI is
 * USDS one for one and both tips are fixed when the escrow is built, so that is the quote's `net`;
 * a move rebuilt from its burn sums the burn's own fields. The destination's cut is zero on both
 * Sky portals.
 */
export function savingsMoveBasis(
  move: Pick<SavingsMoveRecord, "net" | "vault">,
  burn:
    | Pick<WithdrawalRecord, "rawAmount" | "fpcFundingCut" | "relayerTip" | "skyMove">
    | undefined,
): bigint | undefined {
  if (move.vault) return BigInt(move.vault.assets)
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

export interface SavingsLedger {
  /** USDS the claimed moves in put into the vault. */
  putIn: bigint
  /** The USDS the mined moves out took when they left: the vault's figure, else the quote's value. */
  takenOut: bigint
  /** Moves that count: claimed in, or out with its burn mined. */
  counted: number
  /** Shares the counted moves add up to, to compare with the shares held. */
  shares: bigint
  /** Counted moves left out because their figures cannot be derived; `backfilling` while a pass may still read them. */
  excluded: { withdrawalLocalId: string; reason: string; backfilling: boolean }[]
}

/** A pass may still read the figure: its transaction's receipt is owed, or the deposit not yet found. */
const stillReading = (move: SavingsMoveRecord) =>
  !vaultKnownUnknown(move) && (needsVaultFigures(move) || isSavingsMovePending(move))

export function savingsLedger(
  moves: SavingsMoveRecord[],
  burns: ReadonlyMap<string, WithdrawalRecord>,
): SavingsLedger {
  const ledger: SavingsLedger = { putIn: 0n, takenOut: 0n, counted: 0, shares: 0n, excluded: [] }
  for (const move of moves) {
    const burn = burns.get(move.withdrawalLocalId)
    if (move.direction === "in") {
      if (!move.deposit?.claimed) continue
      ledger.counted += 1
      ledger.shares += BigInt(move.deposit.amount)
      const basis = savingsMoveBasis(move, burn)
      if (basis === undefined) {
        ledger.excluded.push({
          withdrawalLocalId: move.withdrawalLocalId,
          reason: vaultKnownUnknown(move) ? move.vaultUnknown! : "no net or burn figures",
          backfilling: stillReading(move),
        })
        continue
      }
      ledger.putIn += basis
    } else {
      // Sent but not yet seen mined: its shares may already have left, so the total waits for it.
      if (burn?.phase === "submitting" && burn.l2TxHash) {
        ledger.counted += 1
        ledger.excluded.push({
          withdrawalLocalId: move.withdrawalLocalId,
          reason: "burn sent, not yet mined",
          backfilling: true,
        })
        continue
      }
      if (burn && UNMINED.has(burn.phase)) continue
      ledger.counted += 1
      ledger.shares -= BigInt(move.amount)
      const taken = move.vault
        ? BigInt(move.vault.assets)
        : move.value !== undefined
        ? BigInt(move.value)
        : undefined
      if (taken === undefined) {
        ledger.excluded.push({
          withdrawalLocalId: move.withdrawalLocalId,
          reason: vaultKnownUnknown(move) ? move.vaultUnknown! : "no value when it left",
          backfilling: stillReading(move),
        })
        continue
      }
      ledger.takenOut += taken
    }
  }
  return ledger
}

/** Earnings to date: the value now plus what left, less what was put in; unknown while a counted move lacks its figure. */
export const savingsEarned = (ledger: SavingsLedger, valueNow: bigint): bigint | undefined =>
  ledger.excluded.length > 0 ? undefined : valueNow + ledger.takenOut - ledger.putIn

/** Unknown only until the passes read the missing figures: every move left out is still being backfilled. */
export const savingsEarningsPending = (ledger: SavingsLedger): boolean =>
  ledger.excluded.length > 0 && ledger.excluded.every((entry) => entry.backfilling)
