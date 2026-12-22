import {
  assetUsd,
  holdingUsd,
  moveInLine,
  moveLines,
  type HoldingRowView,
  type Lookup,
  type MoveDirection,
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

export interface SavingsMoveInput {
  direction: MoveDirection
  savings: SavingsLine
  picked: SavingsLineFigures | undefined
  into: SavingsLineFigures | undefined
  main: bigint | undefined
  mainCap: bigint | undefined
  sharesCap: bigint | undefined
  terms: Pick<HoldingRowView, "words"> | undefined
  amount: bigint | undefined
  maxed: boolean
}

export interface SavingsMoveDraft {
  available: bigint | undefined
  max: bigint | undefined
  burn: bigint | undefined
  feeOnTop: boolean
  priceable: boolean
  assetDecimals: number | undefined
  swapValue: bigint | undefined
}

export type SavingsMoveProblem =
  | { kind: "noTerms" }
  | { kind: "overVault" }
  | { kind: "overspent" }
  | { kind: "feeOverspent"; amount: bigint }
  | { kind: "limit"; limit: LimitProblem }
  | { kind: "price"; fee: bigint | undefined }

export function sharesFor(position: { shares: bigint; value: bigint }, value: bigint): bigint {
  if (position.value === 0n || value >= position.value) return position.shares
  return (value * position.shares) / position.value
}

export function savingsMoveDirection(savings: SavingsLine, asked: MoveDirection) {
  return !moveInLine(savings) && savings.lines.length > 0 ? "out" : asked
}

function figuresOf(input: SavingsMoveInput) {
  const { direction, picked, amount, maxed } = input
  const position = picked?.position ?? null
  const worth = position ? assetUsd(position.value, position) : undefined
  const available = direction === "in" ? input.main : worth
  const maxShares = position ? sharesBurnMax(position.shares, input.sharesCap) : undefined
  const maxValue =
    direction === "in"
      ? withdrawalMaxAtomic(available ?? 0n, input.mainCap) ?? 0n
      : position && worth !== undefined && maxShares !== undefined && position.shares > 0n
      ? (worth * maxShares) / position.shares
      : available ?? 0n
  const max = available !== undefined && maxValue > 0n ? maxValue : undefined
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
    unworded: input.terms !== undefined && input.terms.words === undefined,
    heldElsewhere:
      direction === "out" &&
      moveLines(input.savings, direction).some((figures) => figures.line.id !== picked?.line.id),
  }
}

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

export function savingsMoveProblems(
  input: SavingsMoveInput,
  price: Lookup<Pick<SheetQuote, "amount">>,
): SavingsMoveProblem[] {
  const { direction, mainCap, sharesCap } = input
  const { position, worth, available, burn, feeOnTop, overspent, unworded, heldElsewhere } =
    figuresOf(input)
  const quoted = price.status === "answered" ? price.value : undefined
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
