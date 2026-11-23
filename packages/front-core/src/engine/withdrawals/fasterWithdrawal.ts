/** The faster option a prover tip buys, and how a view shows its last quote. */
import type { QueryState } from "@obsidion/front-core"
import type { FasterWithdrawalQuote } from "./fasterWithdrawalQuote"
import { SWAP_QUOTE_MAX_AGE_MS } from "./swapQuotes"

/** A tip that saves less than this for certain is not worth paying. */
export const FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS = 60

/** The faster option: its tip and both ETAs, in seconds from now. */
export interface FasterWithdrawal {
  proverTip: bigint
  standardEtaSeconds: number
  tippedEtaSeconds: number
  /** What the tip saves wherever in this device's landing window the burn lands. */
  worstSpeedupSeconds: number
  /** The ETAs come from recent L1 proofs, so a prover is known to act on tips. */
  measured: boolean
}

/** Whether a tip buys at least {@link FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS} for certain. */
export const fasterIsWorthIt = (offer: FasterWithdrawal) =>
  offer.worstSpeedupSeconds >= FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS

/** The offer one load makes; none when the tip is zero or the burn may land past the tip cutoff. */
export function fasterWithdrawalOffer({
  estimate,
  quote,
}: FasterWithdrawalQuote): FasterWithdrawal | undefined {
  return quote.proverTip > 0n && !estimate.pastTipCutoff
    ? {
        proverTip: quote.proverTip,
        standardEtaSeconds: estimate.standardEtaSeconds,
        tippedEtaSeconds: estimate.tippedEtaSeconds,
        worstSpeedupSeconds: estimate.worstSpeedupSeconds,
        measured: estimate.confidence === "measured",
      }
    : undefined
}

/** The standard ETA, in seconds from now, known whether or not a tip is offered. */
export interface WithdrawalEta {
  standardSeconds: number
}

/** One quote's offer, stamped with when it was asked, or none, stamped with when it failed or gave up. */
export interface QuotedOffer {
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  quotedAt: number
}

/** The faster option, the standard ETA, and whether the first quote is still being worked out. */
export interface FasterWithdrawalState {
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  /** The offer is from a quote that has settled, with no newer one out. */
  current: boolean
  loading: boolean
}

/**
 * The offer as a view shows it at `now`: none once two refreshes old, and current only while no
 * quote is out. It loads until a quote answers, or until the view's own wait ends at `waitEndsAt`.
 */
export function shownOffer(
  state: QueryState<QuotedOffer>,
  now: number,
  waitEndsAt?: number,
): FasterWithdrawalState {
  const value = state.status === "ready" ? state.value : undefined
  const young = value !== undefined && now - value.quotedAt < SWAP_QUOTE_MAX_AGE_MS
  const offer = young ? value.offer : undefined
  return {
    offer,
    eta: young ? value.eta : undefined,
    current: offer !== undefined && state.status === "ready" && !state.refreshing,
    loading: !young && !(waitEndsAt !== undefined && now >= waitEndsAt),
  }
}
