/** The faster option a latency tip buys, and how a view shows its last quote. */
import {
  daiPayoutRelease,
  withdrawalGasLimit,
  type DaiPayout,
} from "@obsidion/l1-contracts/relay_gas.js"
import { estimateRelayCharge, type RelayQuote } from "@obsidion/sdk"
import type { QueryState } from "../runtime/query"
import type { FasterWithdrawalQuote } from "./fasterWithdrawalQuote"
import { SWAP_QUOTE_MAX_AGE_MS } from "./swapQuotes"

/** A tip that saves less than this for certain is not worth paying. */
export const FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS = 60

/** The faster option: its price and both ETAs, in seconds from the burn's landing. */
export interface FasterWithdrawal {
  /** What it costs, in the burned token: the burn pays it to the fee jar in its fee cut. */
  proverTip: bigint
  standardEtaSeconds: number
  tippedEtaSeconds: number
  /** What the tip saves wherever in this device's landing window the burn lands. */
  worstSpeedupSeconds: number
  /** The ETAs come from recent L1 proofs, so a prover is known to act on tips. */
  measured: boolean
  /** The fees that price the burn's release request. */
  relay: RelayQuote
  /** The latency tip that request offers, in AZTEC base units. */
  latencyTip: bigint
}

/** The most a faster burn of DAI that pays out `payout` charges the allowance, in AZTEC base units. */
export const fasterBurnCharge = (
  { relay, latencyTip }: Pick<FasterWithdrawal, "relay" | "latencyTip">,
  payout: DaiPayout,
): bigint =>
  estimateRelayCharge(relay, {
    gasLimit: withdrawalGasLimit(daiPayoutRelease(payout)),
    waitsForProof: true,
    latencyTip,
  })

/** Whether a tip buys at least {@link FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS} for certain. */
export const fasterIsWorthIt = (offer: FasterWithdrawal) =>
  offer.worstSpeedupSeconds >= FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS

/**
 * The offer one load makes; none when the price is zero, the burn may land past the tip cutoff, or
 * the latency tip is above the rail's cap.
 */
export function fasterWithdrawalOffer({
  estimate,
  quote,
  relay,
  latencyTip,
  maxLatencyTip,
}: FasterWithdrawalQuote): FasterWithdrawal | undefined {
  return quote.proverTip > 0n && !estimate.pastTipCutoff && latencyTip <= maxLatencyTip
    ? {
        proverTip: quote.proverTip,
        standardEtaSeconds: estimate.standardEtaSeconds,
        tippedEtaSeconds: estimate.tippedEtaSeconds,
        worstSpeedupSeconds: estimate.worstSpeedupSeconds,
        measured: estimate.confidence === "measured",
        relay,
        latencyTip,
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
 * The offer as a view shows it at `now`: none once two refreshes old or while the account can't pay
 * it, as `pays` says, and current only while no quote is out. It loads until a quote answers and
 * `pays` knows, or until the view's own wait ends at `waitEndsAt`.
 */
export function shownOffer(
  state: QueryState<QuotedOffer>,
  now: number,
  waitEndsAt?: number,
  pays: (offer: FasterWithdrawal) => boolean | undefined = () => true,
): FasterWithdrawalState {
  const value = state.status === "ready" ? state.value : undefined
  const young = value !== undefined && now - value.quotedAt < SWAP_QUOTE_MAX_AGE_MS
  const quoted = young ? value.offer : undefined
  const paid = quoted && pays(quoted)
  const offer = paid ? quoted : undefined
  const answered = young && !(quoted && paid === undefined)
  return {
    offer,
    eta: young ? value.eta : undefined,
    current: offer !== undefined && state.status === "ready" && !state.refreshing,
    loading: !answered && !(waitEndsAt !== undefined && now >= waitEndsAt),
  }
}
