/**
 * How a paylink-funded signup splits the note. The claim burns front-core's `goldenTicketBurn` to
 * the registration SIPA: the signed schedule's floor, the withdrawal fee and the committed prover
 * tip. The rest of the note stays with the new account at once, and the sweep's return deposit
 * lands later. The rows sum to the note: the burn's fixed dust slice, cents the sweep returns, is
 * folded into the network fee rather than shown as funds owed back; a signed minimum is real funds
 * held until the sweep, and counts in the balance after.
 */
import { GOLDEN_TICKET_BRIDGE_REMAINDER, registrationTagPrice } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { TicketSignupFunding } from "@obsidion/front-core/headless"

export interface PaylinkSignupQuote {
  paylink?: bigint
  /** What the claim leaves in the wallet at once: the note less the burn. */
  youReceive?: bigint
  /** `youReceive` plus the sweep's return deposit, once that lands. */
  eventual?: bigint
  /** What the signed fee charges for the tag; zero where the tag is waived. */
  tagFee: bigint
  /** The tag costs nothing. */
  tagWaived: boolean
  /** The signed fee's part that is not the tag's, the withdrawal fee, and the sweep's dust. */
  networkFee: bigint
  /** The committed prover tip; zero when the burn does not tip. */
  provingFee: bigint
  /** A signed minimum the sweep sends back after the fee; zero for dust. */
  returned: bigint
  /** The gross the claim burns to the SIPA. */
  burn: bigint
  /** The note covers the burn with something left over. Undefined while its amount is unknown. */
  covers?: boolean
}

/** Prices one ticket signup. */
export function paylinkSignupQuote(args: {
  paylink?: bigint
  schedule: RegistrationSchedule
  proverTip: bigint
  /** The source executor's withdrawal fee. */
  withdrawalFee: bigint
  /** A golden ticket's schedule, or one on a signed waiver: the tag is free, and the whole signed
   *  fee is the network's. */
  ticket?: boolean
  /** What the claim burns and the note leaves: front-core's `ticketSignupFunding` of these figures. */
  funding: TicketSignupFunding
}): PaylinkSignupQuote {
  const { paylink, schedule, proverTip, withdrawalFee, ticket } = args
  const { burn, coverage } = args.funding
  const tagFee = ticket ? 0n : registrationTagPrice(schedule.fee)
  const dust = burn.returned <= GOLDEN_TICKET_BRIDGE_REMAINDER
  return {
    paylink,
    youReceive: coverage?.immediate,
    eventual: coverage?.eventual,
    tagFee,
    tagWaived: tagFee === 0n,
    networkFee: schedule.fee - tagFee + withdrawalFee + (dust ? burn.returned : 0n),
    provingFee: proverTip,
    returned: dust ? 0n : burn.returned,
    burn: burn.burn,
    covers: coverage?.covers,
  }
}
