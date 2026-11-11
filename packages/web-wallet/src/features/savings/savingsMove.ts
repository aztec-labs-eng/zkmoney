import { savingsValue, type MoveDelay, type MoveRecord, type MoveState } from "@obsidion/front-core"
import type { SavingsAccount } from "./AccountSwitcher/AccountSwitcher"

/** The account a move's deposit lands in. */
export const savingsMoveDestination = (move: Pick<MoveRecord, "direction">): SavingsAccount =>
  move.direction === "in" ? "savings" : "main"

/** A move an old version's record shows unfinished when that version closed. It can't finish here. */
export const isStrandedMove = (move: Pick<MoveRecord, "phase">): boolean =>
  move.phase === "migrated"

/**
 * What a move's row and sheet say of it: `stranded` for one an old version left unfinished,
 * `delayed` with what its release waits on, else `moving` from submit until the destination claims
 * the deposit. A move whose escrow's DAI was recovered ends `recovered`.
 */
export type SavingsMoveStatus =
  | { kind: "stranded" | "failed" | "recovered" | "moving" }
  | { kind: "delayed"; reason: MoveDelay }

/** Undefined once the deposit is claimed. */
export function savingsMoveStatus(
  move: Pick<MoveRecord, "phase">,
  state: MoveState,
): SavingsMoveStatus | undefined {
  if (isStrandedMove(move)) return { kind: "stranded" }
  switch (state.kind) {
    case "failed":
    case "dropped":
      return { kind: "failed" }
    case "recovered":
      return { kind: "recovered" }
    case "done":
      return undefined
    case "delayed":
      // Once the relayer dropped the release, the vault's cause clearing no longer finishes the move.
      return { kind: "delayed", reason: state.dropped ? "relayerDropped" : state.reason }
    default:
      return { kind: "moving" }
  }
}

/** The DAI value of what the move burned: its amount moving in, the quoted redemption moving out. */
export const moveValue = (move: Pick<MoveRecord, "direction" | "amount" | "quote">) =>
  move.direction === "in" ? move.amount : move.quote?.expectedOut

/**
 * The dollars a row shows for a move, as `perspective` sees it. A credit into Savings is what the
 * move put in, fixed from its record; sUSDS shares are priced at the vault's share price, never
 * shown as a count, and a figure with no price or record yet is unknown.
 */
export function savingsMoveFigure(
  move: Pick<MoveRecord, "direction" | "amount" | "quote" | "deposit" | "assets">,
  perspective: SavingsAccount,
  sharePrice?: bigint,
): bigint | undefined {
  const into = move.direction === "in"
  const credit = into === (perspective === "savings")
  const priced = (shares: bigint) =>
    sharePrice === undefined ? undefined : savingsValue(shares, sharePrice)
  if (into && credit) {
    return (
      move.assets ??
      move.quote?.conversionOut ??
      (move.deposit ? priced(move.deposit.amount) : move.amount)
    )
  }
  if (credit && move.deposit) return move.deposit.amount
  // A move out's debit: the USDS the vault paid for its shares, once read.
  if (!into && move.assets !== undefined) return move.assets
  const fallback = into ? move.amount : priced(move.amount)
  return (credit ? move.quote?.conversionOut : moveValue(move)) ?? fallback
}
