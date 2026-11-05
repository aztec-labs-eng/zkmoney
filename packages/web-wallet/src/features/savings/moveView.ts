/** How a move reads on a row and its sheet: its state, figure and the holding it names. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { savingsMoveLabel } from "@obsidion/front-core"
import type { SavingsDirection, WithdrawalRecord } from "@obsidion/front-core"
import { baseUsd, sharesUsd, toUsd } from "@obsidion/front-core/holdings"
import type { HoldingValue, YieldValues } from "@obsidion/front-core/holdings"
import { selectMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord, MoveState } from "@obsidion/front-core/moves"
import type { StatusLabel } from "@obsidion/web-ds"
import { usdAtomicFloor } from "../../ui/format"

/** The move's state; proving until its burn's record is loaded. */
export const moveStateOf = (
  move: MoveRecord,
  burn: WithdrawalRecord | undefined,
  now: number,
): MoveState => (burn ? selectMoveState(move, burn, now) : { kind: "proving" })

/** The relayer gave up on the release: only the executor's recovery returns the funds. */
export const needsRecovery = (state: MoveState): boolean =>
  state.kind === "delayed" && state.dropped

/** The row's badge: none once claimed, the move's own words while it is on its way. */
export function moveStatus(move: MoveRecord, state: MoveState): StatusLabel | undefined {
  if (state.kind === "done") return undefined
  if (state.kind === "failed") return "Failed"
  if (needsRecovery(state)) return "Needs recovery"
  return savingsMoveLabel(move.direction)
}

/**
 * The move's dollars: what left the base moving in; moving out, what landed in the base once
 * claimed, else the shares at the holding's share price. A spot base's token is priced at its feed.
 */
export function moveUsd(move: MoveRecord, holding: HoldingValue | undefined): bigint | undefined {
  const figure = holding?.figure
  const inBase = move.direction === "in" ? move.amount : move.deposit?.amount
  if (inBase !== undefined) {
    if (figure) return baseUsd(inBase, figure)
    return holding?.baseHolding ? undefined : toUsd(inBase, DEFAULT_DECIMALS)
  }
  return figure ? sharesUsd(move.amount, figure) : undefined
}

/** The move's holding: its name and figure. */
export const moveHolding = (holdings: YieldValues | undefined, move: MoveRecord) =>
  holdings?.holdings.find((p) => p.featureId === move.featureId)

/** What the tray and the bell call a move while it sends: a move in's dollar value, else its route. */
export const moveSummary = (direction: SavingsDirection, amount: bigint): string =>
  direction === "in" ? `${usdAtomicFloor(amount)} to Savings` : "Savings to Main Account"
