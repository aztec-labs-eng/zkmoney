import type { GoldenTicketOffer, QueryState, WithdrawalRecord } from "@obsidion/front-core/headless"
import { voucherAnswer } from "./linkVoucher"
import { linkTicketEligibility } from "./ticketThreshold"

/** What the visitor page reads to decide what it offers. */
export interface VisitorReads {
  /** The network's ticket offer: undefined while unread or failed, null when there is none. */
  offered: GoldenTicketOffer | null | undefined
  /** This browser already saw the link's ticket refused as spent. */
  spent: boolean
  /** The link's voucher read. */
  voucher: QueryState<number>
  /** The link can still be claimed: one that can't has no voucher to use. */
  unclaimed: boolean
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
  offered,
  spent,
  voucher,
  unclaimed,
  amount,
  withdrawal,
  cashOut,
  resumable,
}: VisitorReads) {
  // A ticket this browser already saw refused as spent is no ticket.
  const offer = offered && spent ? null : offered
  const { uses, failed } = voucherAnswer(voucher, unclaimed)
  const canCashOut = !!uses && uses > 0
  const eligibility = linkTicketEligibility(offer, amount, canCashOut && !resumable)
  return {
    offer,
    /** The voucher read failed: the page offers its retry. */
    failed,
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
