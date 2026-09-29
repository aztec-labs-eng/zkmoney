import { parseUnits } from "viem"

/**
 * Whether a link's note may start a new ticket signup. `unknown` is an amount or threshold not read
 * yet, or not a base-unit integer: no signup starts on it. The redeem checks the live threshold again.
 */
export type TicketEligibility = "eligible" | "below_threshold" | "unknown"

export const isBaseUnits = (value: string | undefined): value is string =>
  value !== undefined && /^\d+$/.test(value)

/** Both figures in base units; a note equal to the threshold is eligible. */
export function ticketEligibility(
  amount: string | undefined,
  threshold: string | undefined,
): TicketEligibility {
  if (!isBaseUnits(amount) || !isBaseUnits(threshold)) return "unknown"
  return BigInt(amount) >= BigInt(threshold) ? "eligible" : "below_threshold"
}

/** A link's amount in base units. The page's figure is the note's exact `formatUnits` output. */
export function linkBaseUnits(amount: string | undefined, decimals: number): string | undefined {
  if (!amount) return undefined
  try {
    return parseUnits(amount, decimals).toString()
  } catch {
    return undefined
  }
}

/** `minimum` is the threshold as the surface formats amounts. */
export const belowTicketThresholdCopy = (minimum: string) =>
  `This payment is below the ${minimum} minimum for a new account.`
