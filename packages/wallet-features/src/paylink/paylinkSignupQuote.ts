import { GOLDEN_TICKET_BRIDGE_REMAINDER, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { TicketSignupFunding } from "@obsidion/front-core/headless"
import { ticketTagCharge } from "../registration/registrationAsk"

export interface PaylinkSignupQuote {
  paylink?: bigint
  youReceive?: bigint
  eventual?: bigint
  tagFee?: bigint
  tagWaived?: boolean
  networkFee: bigint
  provingFee: bigint
  returned: bigint
  burn: bigint
  covers?: boolean
}

export function paylinkSignupQuote(args: {
  paylink?: bigint
  schedule: RegistrationSchedule
  sweepFee?: bigint
  proverTip: bigint
  withdrawalFee: bigint
  ticket?: boolean
  funding: TicketSignupFunding
}): PaylinkSignupQuote {
  const { paylink, schedule, sweepFee, proverTip, withdrawalFee, ticket } = args
  const { burn, coverage } = args.funding
  const tagFee = ticket && sweepFee !== undefined ? 0n : ticketTagCharge(schedule, sweepFee)
  const sweepPart = tagFee === undefined ? schedule.fee : schedule.fee - tagFee
  const dust = burn.returned <= GOLDEN_TICKET_BRIDGE_REMAINDER
  return {
    paylink,
    youReceive: coverage?.immediate,
    eventual: coverage?.eventual,
    tagFee,
    tagWaived: tagFee === undefined ? undefined : tagFee === 0n,
    networkFee: sweepPart + withdrawalFee + WITHDRAW_RELAYER_TIP + (dust ? burn.returned : 0n),
    provingFee: proverTip,
    returned: dust ? 0n : burn.returned,
    burn: burn.burn,
    covers: coverage?.covers,
  }
}
