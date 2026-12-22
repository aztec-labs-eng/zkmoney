import type { GoldenTicketOffer, QueryState, WithdrawalRecord } from "@obsidion/front-core/headless"
import { voucherAnswer } from "./linkVoucher"
import { linkTicketEligibility } from "./ticketThreshold"

export interface VisitorReads {
  offered: GoldenTicketOffer | null | undefined
  spent: boolean
  voucher: QueryState<number>
  unclaimed: boolean
  amount: string | undefined
  withdrawal: WithdrawalRecord | undefined
  cashOut: boolean
  resumable: boolean
}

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
  const offer = offered && spent ? null : offered
  const { uses, failed } = voucherAnswer(voucher, unclaimed)
  const canCashOut = !!uses && uses > 0
  const eligibility = linkTicketEligibility(offer, amount, canCashOut && !resumable)
  return {
    offer,
    failed,
    known: uses !== undefined,
    canCashOut,
    tracking: !!withdrawal && !cashOut,
    eligibility,
    ticketOffered:
      offer === undefined || eligibility === "unknown" ? undefined : eligibility === "eligible",
  }
}
