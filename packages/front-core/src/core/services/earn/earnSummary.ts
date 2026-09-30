/**
 * The one view-model the Earn screens read: the headline figures, the moves still on the rail,
 * the ones that need a look, and whether the two actions are open. Pure, so the hook calls it
 * with `now` on every tick and the tests hand it snapshots. Amounts in flight are summed into
 * their own lines and never folded into a headline; nothing here touches Home, which stays
 * `useBalance().walletBalance` verbatim.
 */

import { EARN_TERMINAL_PHASES } from "./types"
import type { EarnCapabilities, EarnMove, EarnSnapshot } from "./types"
import { apyLabel } from "./earnCopy"
import { projectValueAtomic, sharesToDai } from "./earnMath"
import { earnMoveView, type EarnMoveView, type EarnMoveViewOptions } from "./earnMoveView"

export interface EarnSummary {
  /** A position with shares behind it. */
  funded: boolean
  /** Completed days funded; null when the adapter cannot establish the start date. */
  streakDays: number | null
  /** Value at the last read. */
  valueAtomic: bigint
  /** Value carried to `now` at the rate when `capabilities.liveEstimate`; else `valueAtomic`. */
  estimatedValueAtomic: bigint
  /**
   * `valueAtomic − costBasisAtomic`; null when the cost basis is unknown or `growthFigure` is
   * off.
   */
  growthAtomic: bigint | null
  apy: number | null
  /** "5.5% APY" or null while the rate is unknown. */
  apyLabel: string | null
  /** Non-terminal moves, newest first, with their views. */
  pending: EarnMoveView[]
  /** Delayed, recoverable or failed moves the user should look at, newest first. */
  attention: EarnMoveView[]
  /** Sums of in-transit moves, shown as lines, never folded into a headline. */
  inTransitToEarnAtomic: bigint
  inTransitToHomeAtomic: bigint
  canStake: boolean
  canExit: boolean
}

/** Newest first, as `BridgeActivityFeed` orders its merged list. */
function newestFirst(moves: EarnMove[]): EarnMove[] {
  return [...moves].sort((a, b) => b.startTime - a.startTime)
}

/** A row the attention strip points at. `failed` is terminal but still needs a look. */
function needsAttention(view: EarnMoveView): boolean {
  const { phase } = view.move
  return view.delayed || phase === "recoverable" || phase === "failed"
}

/**
 * DAI an in-transit exit-l2 puts back in Home: the quote's net figure, else the burned shares at
 * today's price, or the price fixed at submit. Shares with no price add nothing rather than a
 * guess.
 */
function exitDaiAtomic(move: EarnMove, snapshot: EarnSnapshot): bigint {
  if (move.arrival?.daiNetAtomic !== undefined) return move.arrival.daiNetAtomic
  const price = snapshot.position?.sharePriceAtomic ?? move.arrival?.sharePriceAtomic
  return price === undefined ? 0n : sharesToDai(move.inputAtomic, price)
}

/**
 * `opts` reaches every `earnMoveView` unchanged: the connected L1 wallet decides whether a paused
 * exit offers raw sUSDS, and the mock's thresholds and timeline keep delayed/ETA on its clock.
 */
export function earnSummary(
  snapshot: EarnSnapshot,
  moves: EarnMove[],
  capabilities: EarnCapabilities,
  now: number,
  opts: EarnMoveViewOptions = {},
): EarnSummary {
  const { position, rate, health } = snapshot
  const funded = position !== null && position.sharesAtomic > 0n
  const valueAtomic = position?.valueAtomic ?? 0n
  const estimatedValueAtomic =
    position && rate && capabilities.liveEstimate
      ? projectValueAtomic(valueAtomic, position.readAt, now, rate.apy)
      : valueAtomic
  const costBasisAtomic = capabilities.growthFigure ? position?.costBasisAtomic : undefined
  const growthAtomic = costBasisAtomic === undefined ? null : valueAtomic - costBasisAtomic

  // Settled moves are history; a failed one is the exception the attention list keeps.
  const views = newestFirst(moves)
    .filter((move) => !EARN_TERMINAL_PHASES.has(move.phase) || move.phase === "failed")
    .map((move) => earnMoveView(move, now, health, opts))
  const pending = views.filter((view) => !EARN_TERMINAL_PHASES.has(view.move.phase))

  let inTransitToEarnAtomic = 0n
  let inTransitToHomeAtomic = 0n
  for (const { move, fundsLocation } of pending) {
    if (fundsLocation !== "in-transit") continue
    if (move.kind === "stake") inTransitToEarnAtomic += move.inputAtomic
    else if (move.kind === "exit-l2") inTransitToHomeAtomic += exitDaiAtomic(move, snapshot)
  }

  return {
    funded,
    streakDays:
      funded &&
      position.earningSince !== undefined &&
      Number.isFinite(position.earningSince) &&
      position.earningSince <= now
        ? Math.floor((now - position.earningSince) / 86_400_000)
        : null,
    valueAtomic,
    estimatedValueAtomic,
    growthAtomic,
    apy: rate?.apy ?? null,
    apyLabel: rate ? apyLabel(rate.apy) : null,
    pending,
    attention: views.filter(needsAttention),
    inTransitToEarnAtomic,
    inTransitToHomeAtomic,
    canStake: snapshot.hydrated && health.depositPortal !== "frozen",
    canExit: funded && health.withdrawalPortal !== "frozen",
  }
}
