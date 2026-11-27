import type { GoldenTicketOffer, WithdrawalRecord } from "@obsidion/front-core/headless"
import { linkTicketEligibility } from "./ticketThreshold"

/** What the visitor page reads to decide what it offers. */
export interface VisitorReads {
  /** The network's ticket offer: undefined while unread or failed, null when there is none. */
  offer: GoldenTicketOffer | null | undefined
  /** The link's voucher uses: undefined until the read answers. */
  uses: number | undefined
  /**
   * The note's amount in base units, as this page read it: it decides whether a new ticket signup
   * may start, and prices the signup's split at once.
   */
  amount: string | undefined
  /** This browser's cash-out of the link. */
  withdrawal: WithdrawalRecord | undefined
  cashOut: boolean
  /** The link's ticket signup already holds a passkey or a registration. */
  resumable: boolean
}

/** What the visitor page can offer, from what it read. */
export function visitorChoice({
  offer,
  uses,
  amount,
  withdrawal,
  cashOut,
  resumable,
}: VisitorReads) {
  const canCashOut = !!uses && uses > 0
  const eligibility = linkTicketEligibility(offer, amount, canCashOut && !resumable)
  return {
    known: uses !== undefined,
    canCashOut,
    /** The burn seeds its record before it proves; the sheet that started it stays up until it hands off. */
    tracking: !!withdrawal && !cashOut,
    eligibility,
    /** Whether the network offered to pay this visitor's registration; unset until that is known. */
    ticketOffered:
      offer === undefined || eligibility === "unknown" ? undefined : eligibility === "eligible",
  }
}
