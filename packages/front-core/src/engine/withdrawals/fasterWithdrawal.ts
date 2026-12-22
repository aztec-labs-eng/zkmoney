import type { QueryState } from "../runtime/query"
import type { FasterWithdrawalQuote } from "./fasterWithdrawalQuote"
import { SWAP_QUOTE_MAX_AGE_MS } from "./swapQuotes"

export const FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS = 60

export interface FasterWithdrawal {
  proverTip: bigint
  standardEtaSeconds: number
  tippedEtaSeconds: number
  worstSpeedupSeconds: number
  measured: boolean
}

export const fasterIsWorthIt = (offer: FasterWithdrawal) =>
  offer.worstSpeedupSeconds >= FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS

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

export interface WithdrawalEta {
  standardSeconds: number
}

export interface QuotedOffer {
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  quotedAt: number
}

export interface FasterWithdrawalState {
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  current: boolean
  loading: boolean
}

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
