import { formatUnits } from "viem"
import { amountProblem } from "./amountInput"
import { AMOUNT_MAX_DECIMALS } from "./validate"

/** Typed amount as a number, or NaN when `amountProblem` finds one (`2-`, `1e3`, `1.111`, spaces). */
export function parseAmount(text: string): number {
  return text && !amountProblem(text) ? Number(text) : NaN
}

/** MAX-button text: the balance floored to cents, so it passes `amountProblem` and can never overspend. */
export function floorToCents(atomic: bigint, decimals: number): string {
  return floorTo(atomic, decimals, AMOUNT_MAX_DECIMALS)
}

/** The balance floored to `places` decimals. */
export function floorTo(atomic: bigint, decimals: number, places: number): string {
  return formatUnits(floorAtomic(atomic, decimals, places), decimals)
}

/** `floorTo` in base units. */
export function floorAtomic(atomic: bigint, decimals: number, places: number): bigint {
  if (places >= decimals) return atomic
  return atomic - (atomic % 10n ** BigInt(decimals - places))
}
