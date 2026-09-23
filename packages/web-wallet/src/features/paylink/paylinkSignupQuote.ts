/**
 * How a paylink-funded signup spends the note. The claim exits the whole note to the registration
 * SIPA: the portal takes the tips and its withdrawal cut on release, the sweep takes the signed fee
 * and the deposit cut, and what is left comes back to the new account as an L2 deposit once the
 * tag registers. Nothing is spendable before that.
 */
import { GOLDEN_TICKET_PROVER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { goldenTicketBurn, goldenTicketCoverage, type GoldenTicketCuts } from "@obsidion/front-core"
import { ticketTagCharge } from "../onboarding/registrationAsk"

export interface PaylinkSignupQuote {
  paylink?: bigint
  /** What the claim leaves spendable at once. Always zero: the whole note leaves for the SIPA. */
  immediate: bigint
  /** What comes back to the wallet once the tag registers: the note less every deduction. */
  eventual?: bigint
  /** The signed fee's part above the live sweep fee. Undefined until that fee is read. */
  tagFee?: bigint
  /** The signed fee is exactly the sweep fee. Undefined until that fee is read. */
  tagWaived?: boolean
  /** The sweep fee, both portal cuts and the processor tip. */
  networkFee: bigint
  provingFee: bigint
  /** The least the note must exceed for the registration to sweep and the return to bridge. */
  burn: bigint
  /** The note exceeds that minimum. Undefined while its amount is unknown. */
  covers?: boolean
}

/** Prices one ticket signup; the caller supplies the live cuts, so an unread cut prices nothing. */
export function paylinkSignupQuote(args: {
  paylink?: bigint
  schedule: RegistrationSchedule
  cuts: GoldenTicketCuts
  sweepFee?: bigint
}): PaylinkSignupQuote {
  const { paylink, schedule, cuts, sweepFee } = args
  const burn = goldenTicketBurn(schedule, cuts)
  const tagFee = ticketTagCharge(schedule, sweepFee)
  const sweepPart = tagFee === undefined ? schedule.fee : schedule.fee - tagFee
  const coverage = paylink === undefined ? undefined : goldenTicketCoverage(paylink, schedule, cuts)
  return {
    paylink,
    immediate: 0n,
    eventual: coverage?.eventual,
    tagFee,
    tagWaived: tagFee === undefined ? undefined : tagFee === 0n,
    networkFee: sweepPart + cuts.withdrawalCut + cuts.depositCut + WITHDRAW_PROCESSOR_TIP,
    provingFee: GOLDEN_TICKET_PROVER_TIP,
    burn: burn.burn,
    covers: coverage?.covers,
  }
}
