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

/**
 * Whether a link pays a new user's tag: a ticket on offer, a voucher on the link, and a note at the
 * threshold. Undefined where no ticket can apply.
 */
export function linkTicketEligibility(
  offer: { threshold: string } | null | undefined,
  amount: string | undefined,
  voucher: boolean,
): TicketEligibility | undefined {
  return offer && voucher ? ticketEligibility(amount, offer.threshold) : undefined
}
