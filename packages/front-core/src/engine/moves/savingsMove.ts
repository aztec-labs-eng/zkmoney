import {
  assetUsd,
  holdingUsd,
  type HoldingPrice,
} from "../../core/services/holdings/holdingFigures"
import type { MoveDelay, MoveState } from "./moveState"
import type { MoveRecord } from "./moveTransition"

export type SavingsAccount = "main" | "savings"

export const savingsMoveDestination = (
  move: Pick<MoveRecord, "direction" | "intoHoldingId">,
): SavingsAccount =>
  move.direction === "in" || move.intoHoldingId !== undefined ? "savings" : "main"

export const isStrandedMove = (move: Pick<MoveRecord, "phase">): boolean =>
  move.phase === "migrated"

export type SavingsMoveStatus =
  | { kind: "stranded" | "failed" | "recovered" | "moving" }
  | { kind: "delayed"; reason: MoveDelay }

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
      return { kind: "delayed", reason: state.reason }
    default:
      return { kind: "moving" }
  }
}

export const moveValue = (
  move: Pick<MoveRecord, "direction" | "amount" | "quote">,
  price?: HoldingPrice,
) =>
  move.direction === "in"
    ? move.amount
    : move.quote && price && assetUsd(move.quote.burnOut ?? move.quote.expectedOut, price)

export const moveNet = (move: Pick<MoveRecord, "direction" | "quote">, price?: HoldingPrice) =>
  move.direction === "out"
    ? move.quote?.conversionOut
    : move.quote && price && assetUsd(move.quote.conversionOut, price)

export function savingsMoveFigure(
  move: Pick<MoveRecord, "direction" | "amount" | "quote" | "deposit" | "assets">,
  perspective: SavingsAccount,
  price?: HoldingPrice,
): bigint | undefined {
  const into = move.direction === "in"
  const credit = into === (perspective === "savings")
  const assets = (amount: bigint) => price && assetUsd(amount, price)
  const shares = (amount: bigint) => price && holdingUsd(amount, price)
  if (into && credit) {
    const put = move.assets ?? move.quote?.conversionOut
    if (put !== undefined) return assets(put)
    return move.deposit ? shares(move.deposit.amount) : move.amount
  }
  if (credit && move.deposit) return move.deposit.amount
  if (!into && move.assets !== undefined) return assets(move.assets)
  if (credit) return move.quote?.conversionOut ?? shares(move.amount)
  return into || move.quote ? moveValue(move, price) : shares(move.amount)
}

export function vaultSwapFigures(
  move: Pick<MoveRecord, "amount" | "quote" | "deposit" | "assets">,
  from?: HoldingPrice,
  into?: HoldingPrice,
): { left?: bigint; fee?: bigint; net?: bigint; landed?: bigint } {
  const quoted = move.quote && into && assetUsd(move.quote.conversionOut, into)
  const landed =
    into &&
    (move.deposit
      ? holdingUsd(move.deposit.amount, into)
      : move.assets === undefined
      ? undefined
      : assetUsd(move.assets, into))
  return {
    ...(from ? { left: holdingUsd(move.amount, from) } : {}),
    ...(quoted === undefined || !move.quote?.routed
      ? {}
      : { net: quoted, fee: (quoted * (move.amount - move.quote.routed)) / move.quote.routed }),
    ...(landed === undefined ? {} : { landed }),
  }
}
