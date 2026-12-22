import { usdAtomicFloor } from "../format"

export const ESTIMATE_TITLE = "Estimated at today's rate, refreshes with the network"

const ATOMIC_PER_DOLLAR = 10n ** 18n
const MIN_TICKING_DIGITS = 4
const MAX_TICKING_DIGITS = 7

export function tickingDigits(atomic: bigint): number {
  const dollars = String(atomic > 0n ? atomic / ATOMIC_PER_DOLLAR : 0n).length
  return Math.min(MAX_TICKING_DIGITS, Math.max(MIN_TICKING_DIGITS, 8 - dollars))
}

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
