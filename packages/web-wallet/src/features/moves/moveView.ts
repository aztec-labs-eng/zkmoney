/** How a move reads on a row and its sheet: its state, figure and the holding it names. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SavingsDirection } from "@obsidion/front-core"
import { sharesUsd, toUsd } from "@obsidion/front-core/holdings"
import type { HoldingFigure, HoldingValue, YieldValues } from "@obsidion/front-core/holdings"
import type { MoveRecord, MoveState } from "@obsidion/front-core/moves"
import type { StatusLabel } from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import { usdAtomicFloor } from "../../ui/format"
import type { MoveProduct } from "./moveProduct"
import copy from "./moveView.copy"

/** The relayer gave up on the release: only the rail's recovery returns the funds. */
export const needsRecovery = (state: MoveState): boolean =>
  state.kind === "delayed" && state.dropped

/** The row's badge: none once claimed, the move's own words while it is on its way. */
export function moveStatus(
  move: MoveRecord,
  state: MoveState,
  product: MoveProduct,
): StatusLabel | undefined {
  if (state.kind === "done") return undefined
  if (state.kind === "failed") return copy.status.failed
  if (state.kind === "recovered") return copy.status.recovered
  if (needsRecovery(state)) return copy.status.needsRecovery
  return product.copy.moving[move.direction]
}

/**
 * The move's dollars: what left Main moving in; moving out, what landed in Main once claimed,
 * else the shares at the holding's share price.
 */
export function moveUsd(move: MoveRecord, figure: HoldingFigure | undefined): bigint | undefined {
  if (move.direction === "in") return toUsd(move.amount, DEFAULT_DECIMALS)
  if (move.deposit) return toUsd(move.deposit.amount, DEFAULT_DECIMALS)
  if (!figure) return undefined
  return sharesUsd(move.amount, figure)
}

/** The move's holding, yield or spot: its kind, name and figure. */
export const moveHolding = (
  values: { yield: YieldValues; spot: readonly HoldingValue[] },
  move: MoveRecord,
): HoldingValue | undefined =>
  [...values.yield.holdings, ...values.spot].find((p) => p.featureId === move.featureId)

/** What the tray and the bell call a move while it sends: a move in's dollar value, else its route. */
export const moveSummary = (
  direction: SavingsDirection,
  amount: bigint,
  { copy }: MoveProduct,
): string =>
  direction === "in" ? fmt(copy.summary.in, { amount: usdAtomicFloor(amount) }) : copy.summary.out
