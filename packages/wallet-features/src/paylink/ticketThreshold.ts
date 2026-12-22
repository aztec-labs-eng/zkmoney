import { isBaseUnits } from "@obsidion/core/constants"

export type TicketEligibility = "eligible" | "below_threshold" | "unknown"

export function ticketEligibility(
  amount: string | undefined,
  threshold: string | undefined,
): TicketEligibility {
  if (!isBaseUnits(amount) || !isBaseUnits(threshold)) return "unknown"
  return BigInt(amount) >= BigInt(threshold) ? "eligible" : "below_threshold"
}

export function linkTicketEligibility(
  offer: { threshold: string } | null | undefined,
  amount: string | undefined,
  voucher: boolean,
): TicketEligibility | undefined {
  return offer && voucher ? ticketEligibility(amount, offer.threshold) : undefined
}
