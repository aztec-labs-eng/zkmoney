import {
  assetUsd,
  holdingUsd,
  moveInLine,
  moveLines,
  type HoldingRowView,
  type Lookup,
  type SavingsDirection,
  type SavingsLine,
  type SavingsLineFigures,
} from "@obsidion/front-core/headless"
import {
  sharesBurnLimitProblem,
  sharesBurnMax,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../limits/withdrawalLimit"
import type { LimitProblem } from "../../limits/publicLimitWords"
import { refusedMoveFee } from "../../savings/moveFee"
import type { SheetQuote } from "./movePrice"

/** What a move between Main and Savings starts from, as each front reads it. */
export interface SavingsMoveInput {
  direction: SavingsDirection
  savings: SavingsLine
  /** The line the move goes through, as `moveLine` picks it. */
  picked: SavingsLineFigures | undefined
  /** The line a swap moves the shares into; undefined for a move between Main and Savings. */
  into: SavingsLineFigures | undefined
  /** Main's DAI; undefined until read this Session. */
  main: bigint | undefined
  /** Main's per-transaction cap, which a move in's DAI meets. */
  mainCap: bigint | undefined
  /** The picked line's per-burn cap, which a move out's shares meet. */
  sharesCap: bigint | undefined
  /** The vault the move puts funds into: a move in's, or a swap's destination. */
  terms: Pick<HoldingRowView, "words"> | undefined
  /** The typed figure, in dollars. */
  amount: bigint | undefined
  /** MAX stands: the move takes all it can. */
  maxed: boolean
}

/** A move's figures before it is priced. */
export interface SavingsMoveDraft {
  /** What the source holds, in dollars; undefined until read. */
  available: bigint | undefined
  /** What MAX moves, in dollars; undefined while nothing can move. */
  max: bigint | undefined
  /** What the burn removes: DAI moving in, shares moving out. */
  burn: bigint | undefined
  /** A move in pays its fee on top, so Savings receives what was typed; MAX has nothing on top. */
  feeOnTop: boolean
  /** The burn can be priced: it moves something the source holds, into a vault that takes funds. */
  priceable: boolean
  /** The decimals of the asset the quote's vault side is in: a swap's destination's, else the line's. */
  assetDecimals: number | undefined
  /** What a swap's burn is worth in dollars, at the source's price; undefined for any other move. */
  swapValue: bigint | undefined
}

/** Why a move can't go, in the order a front shows them, one at a time. */
export type SavingsMoveProblem =
  | { kind: "noTerms" }
  | { kind: "overVault" }
  | { kind: "overspent" }
  | { kind: "feeOverspent"; amount: bigint }
  | { kind: "limit"; limit: LimitProblem }
  | { kind: "price"; fee: bigint | undefined }

/** The shares worth `value` dollars, at the position's dollar value; every share for all of it. */
export function sharesFor(position: { shares: bigint; value: bigint }, value: bigint): bigint {
  if (position.value === 0n || value >= position.value) return position.shares
  return (value * position.shares) / position.value
}

/** The direction a move takes: lines the profile no longer lists only let their shares leave. */
export function savingsMoveDirection(savings: SavingsLine, asked: SavingsDirection) {
  return !moveInLine(savings) && savings.lines.length > 0 ? "out" : asked
}

function figuresOf(input: SavingsMoveInput) {
  const { direction, picked, amount, maxed } = input
  const position = picked?.position ?? null
  // What the shares are worth, in dollars like the typed figure.
  const worth = position ? assetUsd(position.value, position) : undefined
  const available = direction === "in" ? input.main : worth
  const maxShares = position ? sharesBurnMax(position.shares, input.sharesCap) : undefined
  // MAX moving in stops at Main's withdrawal limit; moving out, at the per-burn share maximum.
  const maxValue =
    direction === "in"
      ? withdrawalMaxAtomic(available ?? 0n, input.mainCap) ?? 0n
      : position && worth !== undefined && maxShares !== undefined && position.shares > 0n
      ? (worth * maxShares) / position.shares
      : available ?? 0n
  const max = available !== undefined && maxValue > 0n ? maxValue : undefined
  // While MAX stands the move takes the whole balance, so a move out leaves no share behind.
  const burn =
    maxed && max !== undefined
      ? direction === "in"
        ? max
        : maxShares
      : amount === undefined
      ? undefined
      : direction === "in"
      ? amount
      : position && worth !== undefined
      ? sharesFor({ shares: position.shares, value: worth }, amount)
      : undefined
  return {
    position,
    worth,
    available,
    max,
    burn,
    feeOnTop: direction === "in" && !maxed,
    overspent: available !== undefined && amount !== undefined && amount > available,
    // A vault without words for its provider's terms takes no funds.
    unworded: input.terms !== undefined && input.terms.words === undefined,
    // A move out takes one vault's shares; past them, another vault that holds some may cover it.
    heldElsewhere:
      direction === "out" &&
      moveLines(input.savings, direction).some((figures) => figures.line.id !== picked?.line.id),
  }
}

/** MAX, the burn for the typed figure or MAX, and whether the burn can be priced. */
export function savingsMoveDraft(input: SavingsMoveInput): SavingsMoveDraft {
  const { position, available, max, burn, feeOnTop, overspent, unworded } = figuresOf(input)
  const { picked, into } = input
  const priceable = burn !== undefined && burn > 0n && !overspent && !unworded
  const assetDecimals = into
    ? into.price?.assetDecimals
    : position?.assetDecimals ?? picked?.price?.assetDecimals
  const swapValue =
    into && picked?.price && burn !== undefined ? holdingUsd(burn, picked.price) : undefined
  return { available, max, burn, feeOnTop, priceable, assetDecimals, swapValue }
}

/**
 * Every problem the move has, in the order a front shows them: the first is the one it shows.
 * `price` is the move's quote, with the fee on top once it is priced.
 */
export function savingsMoveProblems(
  input: SavingsMoveInput,
  price: Lookup<Pick<SheetQuote, "amount">>,
): SavingsMoveProblem[] {
  const { direction, mainCap, sharesCap } = input
  const { position, worth, available, burn, feeOnTop, overspent, unworded, heldElsewhere } =
    figuresOf(input)
  const quoted = price.status === "answered" ? price.value : undefined
  // Once priced, what Main burns is the quote's amount: the typed figure plus the fee.
  const gross = feeOnTop ? quoted?.amount : undefined
  const limit =
    burn === undefined
      ? undefined
      : direction === "in"
      ? withdrawalLimitProblem(burn, mainCap)
      : sharesBurnLimitProblem(burn, sharesCap)
  const grossLimit = gross === undefined ? undefined : withdrawalLimitProblem(gross, mainCap)
  const problems: SavingsMoveProblem[] = []
  if (unworded) problems.push({ kind: "noTerms" })
  if (overspent) problems.push({ kind: heldElsewhere ? "overVault" : "overspent" })
  if (gross !== undefined && available !== undefined && gross > available)
    problems.push({ kind: "feeOverspent", amount: gross })
  const over = limit ?? grossLimit
  if (over) problems.push({ kind: "limit", limit: over })
  if (price.status === "failed")
    problems.push({ kind: "price", fee: refusedMoveFee(price.error, direction, position, worth) })
  return problems
}
