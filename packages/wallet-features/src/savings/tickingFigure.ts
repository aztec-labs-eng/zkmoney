/**
 * The digits that tick under the Savings figure's cents: as many as it takes to see it move.
 * Ported from Harry's #2198 (`splitTicking`).
 */
import { usdAtomicFloor } from "../format"

export const ESTIMATE_TITLE = "Estimated at today's rate, refreshes with the network"

const ATOMIC_PER_DOLLAR = 10n ** 18n
const MIN_TICKING_DIGITS = 4
const MAX_TICKING_DIGITS = 7

/**
 * How many digits tick under a figure: enough that the last one turns at least about once a second
 * at 3% APY, one more per tenfold the value shrinks. Four (micro-dollars) from $1,000 up, seven
 * (nano-dollars) under $10; a value under $1 keeps seven.
 */
export function tickingDigits(atomic: bigint): number {
  const dollars = String(atomic > 0n ? atomic / ATOMIC_PER_DOLLAR : 0n).length
  return Math.min(MAX_TICKING_DIGITS, Math.max(MIN_TICKING_DIGITS, 8 - dollars))
}

/**
 * A value split into the two-decimal figure and the digits that tick beneath it; floored. `digits`
 * fixes how many tick, else `tickingDigits` picks.
 */
export function splitTicking(
  atomic: bigint,
  digits = tickingDigits(atomic > 0n ? atomic : 0n),
): { whole: string; ticking: string } {
  const value = atomic > 0n ? atomic : 0n
  const unit = 10n ** BigInt(16 - digits)
  return {
    whole: usdAtomicFloor(value),
    ticking: String((value / unit) % 10n ** BigInt(digits)).padStart(digits, "0"),
  }
}
