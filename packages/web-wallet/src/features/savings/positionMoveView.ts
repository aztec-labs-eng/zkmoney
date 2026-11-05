/** How a vault move reads on a row and its sheet: its state, figure and the position it names. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { savingsMoveLabel } from "@obsidion/front-core"
import type { SavingsDirection, WithdrawalRecord } from "@obsidion/front-core"
import { selectPositionMoveState, sharesUsd, toUsd } from "@obsidion/front-core/positions"
import type {
  PositionFigure,
  PositionHoldings,
  PositionMoveRecord,
  PositionMoveState,
} from "@obsidion/front-core/positions"
import type { StatusLabel } from "@obsidion/web-ds"
import { usdAtomicFloor } from "../../ui/format"

/** The move's state; proving until its burn's record is loaded. */
export const positionMoveState = (
  move: PositionMoveRecord,
  burn: WithdrawalRecord | undefined,
  now: number,
): PositionMoveState => (burn ? selectPositionMoveState(move, burn, now) : { kind: "proving" })

/** The relayer gave up on the release: only the executor's recovery returns the funds. */
export const needsRecovery = (state: PositionMoveState): boolean =>
  state.kind === "delayed" && state.dropped

/** The row's badge: none once claimed, the move's own words while it is on its way. */
export function positionMoveStatus(
  move: PositionMoveRecord,
  state: PositionMoveState,
): StatusLabel | undefined {
  if (state.kind === "done") return undefined
  if (state.kind === "failed") return "Failed"
  if (needsRecovery(state)) return "Needs recovery"
  return savingsMoveLabel(move.direction)
}

/**
 * The move's dollars: what left Main moving in; moving out, what landed in Main once claimed,
 * else the shares at the position's share price.
 */
export function positionMoveUsd(
  move: PositionMoveRecord,
  figure: PositionFigure | undefined,
): bigint | undefined {
  if (move.direction === "in") return toUsd(move.amount, DEFAULT_DECIMALS)
  if (move.deposit) return toUsd(move.deposit.amount, DEFAULT_DECIMALS)
  if (!figure) return undefined
  return sharesUsd(move.amount, figure)
}

/** The move's position in the holdings: its name and figure. */
export const movePosition = (holdings: PositionHoldings | undefined, move: PositionMoveRecord) =>
  holdings?.positions.find((p) => p.featureId === move.featureId)

/** What the tray and the bell call a move while it sends: a move in's dollar value, else its route. */
export const moveSummary = (direction: SavingsDirection, amount: bigint): string =>
  direction === "in" ? `${usdAtomicFloor(amount)} to Savings` : "Savings to Main Account"
