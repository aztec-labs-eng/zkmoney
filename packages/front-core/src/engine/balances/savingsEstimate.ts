/**
 * The Savings figure between reads: the last read value carried to now at the rate, ticking while
 * the page shows it. Ported from Harry's #2198 (`EARN_ESTIMATE_TICK_MS`).
 */
import { assetUsd } from "../../core/services/holdings/holdingFigures"
import { projectValueAtomic } from "../../core/services/savings/savingsMath"
import {
  savingsTotal,
  selectSavingsEarned,
  type SavingsLine,
  type SavingsPosition,
} from "./savingsLine"

/** Tick while funded with a rate: the micro-cent estimate moves, so must the figure. */
export const SAVINGS_ESTIMATE_TICK_MS = 120

export interface SavingsEstimate {
  /**
   * Savings' worth, carried to now while ticking, else as last read; unknown as the total is,
   * and nothing once loaded with no line.
   */
  value: bigint | undefined
  /** What Savings has earned at that worth; unknown as `selectSavingsEarned` is. */
  earned: bigint | undefined
  /** True while the figure moves: `enabled`, and a funded line with a rate to carry it at. */
  ticking: boolean
}

const moving = (position: SavingsPosition | null): boolean =>
  !!position && position.shares > 0n && (position.rate ?? 0n) > 0n

/** Whether the figure moves: `enabled`, the total known, and a funded line with a rate. */
export const savingsTicking = (savings: SavingsLine, enabled: boolean): boolean =>
  enabled &&
  savingsTotal(savings) !== undefined &&
  savings.lines.some(({ position }) => moving(position))

/** The figures at `now`: each line carried at its own rate while they tick; else as read. */
export function selectSavingsEstimate(
  savings: SavingsLine,
  enabled: boolean,
  now: number,
): SavingsEstimate {
  const carried = savingsTicking(savings, enabled)
  const usdOf = (position: SavingsPosition) => {
    const read = assetUsd(position.value, position)
    return carried && moving(position)
      ? projectValueAtomic(read, position.readAt, now, position.rate!)
      : read
  }
  return {
    value: savings.hydrated && savings.lines.length === 0 ? 0n : savingsTotal(savings, usdOf),
    earned: selectSavingsEarned(savings, usdOf),
    ticking: carried,
  }
}
