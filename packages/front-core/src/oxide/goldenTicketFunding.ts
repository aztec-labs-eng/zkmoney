/**
 * Wallet-side pricing of a golden-ticket registration. The claim exits the whole note to the
 * registration SIPA; the recipient keeps nothing at once and the sweep returns the rest later. The
 * minimum the note must exceed comes from `goldenTicketQuote` in core; this layer adds the tips and
 * the note.
 */
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  goldenTicketQuote,
  WITHDRAW_PROCESSOR_TIP,
  type GoldenTicketQuote,
} from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"

/**
 * The portal's cut on each leg of the round trip, read live. Both are the portal's
 * `FPC_FUNDING_CUT` today; they are priced apart so each leg is funded on its own.
 */
export interface GoldenTicketCuts {
  withdrawalCut: bigint
  depositCut: bigint
}

/** The least a note must exceed for one signed schedule at the live cuts, tips and remainder in. */
export function goldenTicketBurn(
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
): GoldenTicketQuote {
  return goldenTicketQuote(schedule, {
    withdrawalCut: cuts.withdrawalCut,
    depositCut: cuts.depositCut,
    processorTip: WITHDRAW_PROCESSOR_TIP,
    proverTip: GOLDEN_TICKET_PROVER_TIP,
    bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
  })
}

export interface GoldenTicketCoverage extends GoldenTicketQuote {
  noteAmount: bigint
  /** What the recipient can spend as the claim lands. The whole note leaves for the SIPA: zero. */
  immediate: bigint
  /** What the SIPA holds once the portal releases the exit: the note less the tips and the
   *  withdrawal cut. Zero when the tips and cut eat the note. */
  sipaBalance: bigint
  /** The deposit the sweep bridges back: the SIPA balance less the signed fee and the deposit cut.
   *  Zero when the note does not cover. */
  eventual: bigint
  /** The note exceeds the minimum the registration needs. A note equal to it is refused: the
   *  bridge remainder is what keeps the sweep and the return deposit above their floors. */
  covers: boolean
}

/** Whether, and how, one note funds a ticket registration on this schedule at these cuts. */
export function goldenTicketCoverage(
  noteAmount: bigint,
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
): GoldenTicketCoverage {
  const quote = goldenTicketBurn(schedule, cuts)
  const covers = noteAmount > quote.burn
  const released =
    noteAmount - WITHDRAW_PROCESSOR_TIP - GOLDEN_TICKET_PROVER_TIP - cuts.withdrawalCut
  const sipaBalance = released > 0n ? released : 0n
  const returned = sipaBalance - schedule.fee - cuts.depositCut
  return {
    ...quote,
    noteAmount,
    immediate: 0n,
    sipaBalance,
    eventual: covers && returned > 0n ? returned : 0n,
    covers,
  }
}
