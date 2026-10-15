/**
 * Wallet-side pricing of a golden-ticket registration: what the link's note must burn so the
 * registration SIPA sweeps, what the recipient keeps at once, and what the sweep returns later.
 * The figures come from `goldenTicketQuote` in core; this layer adds the tips and the note. The
 * prover tip is the caller's: zero, or the one the review committed to.
 */
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  WITHDRAW_RELAYER_TIP,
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

/** The burn for one signed schedule at the live cuts, with the relayer tip and remainder. */
export function goldenTicketBurn(
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
  proverTip: bigint,
): GoldenTicketQuote {
  return goldenTicketQuote(schedule, {
    withdrawalCut: cuts.withdrawalCut,
    depositCut: cuts.depositCut,
    relayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
  })
}

export interface GoldenTicketCoverage extends GoldenTicketQuote {
  noteAmount: bigint
  /** What the recipient keeps as the claim lands: the note less the burn. */
  immediate: bigint
  /** The immediate balance plus the sweep's return deposit, once that lands. */
  eventual: bigint
  /** The note funds the burn with something left over. A note equal to the burn is refused. */
  covers: boolean
}

/** Whether, and how, one note funds a ticket registration on this schedule at these cuts. */
export function goldenTicketCoverage(
  noteAmount: bigint,
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
  proverTip: bigint,
): GoldenTicketCoverage {
  const quote = goldenTicketBurn(schedule, cuts, proverTip)
  const immediate = noteAmount - quote.burn
  return {
    ...quote,
    noteAmount,
    immediate,
    eventual: immediate + quote.returned,
    covers: noteAmount > quote.burn,
  }
}

/** What the tag change's confirm modal shows. */
export interface TagChangeRows {
  /** The sheet's ask for the new tag. */
  tagPrice: bigint
  /** The relayer tip, both portal cuts, the sweep fee and the prover tip. */
  networkFee: bigint
  /** What the new account receives at once. */
  thenSent: bigint
}

export interface TagChangeQuote extends GoldenTicketCoverage {
  /** The burn to the new tag's registration SIPA. */
  slice: bigint
  /** The rest of the balance, sent to the new account in the same batch. */
  transfer: bigint
  rows: TagChangeRows
}

/**
 * A tag change funds the new tag's registration the way a golden ticket does, out of the old
 * account's balance, and sends the rest on. `covers` is false unless something is left to send.
 */
export function tagChangeQuote(
  balance: bigint,
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
  proverTip: bigint,
  prices: { ask: bigint; sweepFee: bigint },
): TagChangeQuote {
  const coverage = goldenTicketCoverage(balance, schedule, cuts, proverTip)
  return {
    ...coverage,
    slice: coverage.burn,
    transfer: coverage.immediate,
    rows: {
      tagPrice: prices.ask,
      networkFee:
        WITHDRAW_RELAYER_TIP + cuts.withdrawalCut + cuts.depositCut + prices.sweepFee + proverTip,
      thenSent: coverage.immediate,
    },
  }
}
