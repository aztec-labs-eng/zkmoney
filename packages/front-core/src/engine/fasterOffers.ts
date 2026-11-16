/**
 * The Faster offer a tipped burn shows: the prover tip for the burn's checkpoint and what it saves,
 * quoted again while a view offers it.
 */
import { bestEffort } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { quoteWithdrawalProverTip, type ObsidionWallet, type ProverTipQuote } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import {
  WithdrawalSpeedupEstimator,
  type WithdrawalSpeedupEstimate,
} from "../core/services/bridge/withdrawalSpeedup"
import type { BurnDurations } from "./burnDurations"
import { burnLanding } from "./burnTiming"
import type { QueryEntry, QueryFactory, QueryState } from "./query"
import { within } from "./runtime"
import { service, type Service } from "./service"
import { SWAP_QUOTE_MAX_AGE_MS, SWAP_QUOTE_REFRESH_MS } from "./swapQuotes"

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

/** One quote's reads: where the burn lands in its epoch, and the tip for its checkpoint. */
export interface FasterWithdrawalQuote {
  estimate: WithdrawalSpeedupEstimate
  quote: ProverTipQuote
}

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

/** The estimator over the wallet's node: it keeps the proof-latency calibration across flows. */
export const speedupEstimatorService = (
  wallet: Service<ObsidionWallet>,
  publicClient: () => PublicClient,
): Service<WithdrawalSpeedupEstimator> =>
  service(
    "speedupEstimator",
    { from: [wallet], retry: "manual" },
    async ([wallet]) =>
      new WithdrawalSpeedupEstimator({ node: wallet.node, publicClient: publicClient() }),
  )

/** The offer's reads, a demo page's in place of {@link quoteFasterWithdrawal}. */
export type LoadFasterWithdrawal = (signal: AbortSignal) => Promise<FasterWithdrawalQuote>

/** What one quote of the faster withdrawal reads. */
export interface FasterWithdrawalReads {
  /** This device's recent burn times. */
  durations: BurnDurations
  /** The active deployment, which names its prover subsidy. */
  oxideTuple: Pick<QueryEntry<OxideEnvTuple>, "read">
  speedupEstimator: Pick<Service<Pick<WithdrawalSpeedupEstimator, "estimate">>, "ready">
  publicClient: PublicClient
  l1ChainId: number
  /** The sdk's tip quote unless set. */
  quoteTip?: typeof quoteWithdrawalProverTip
}

/** The offer's reads: this device's burn timing, the burn's checkpoint and the tip for it. */
export async function quoteFasterWithdrawal(
  reads: FasterWithdrawalReads,
  signal: AbortSignal,
): Promise<FasterWithdrawalQuote> {
  const tuple = await reads.oxideTuple.read(signal)
  const estimator = await reads.speedupEstimator.ready(signal)
  const estimate = await estimator.estimate(await burnLanding(reads.durations))
  const quote = await (reads.quoteTip ?? quoteWithdrawalProverTip)(reads.publicClient, {
    chainId: BigInt(reads.l1ChainId),
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
  })
  return { estimate, quote }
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

/**
 * The account's faster option, quoted again every {@link SWAP_QUOTE_REFRESH_MS} while a view offers
 * it, since waiting moves the burn later in its epoch. A quote that fails, or runs past
 * {@link SWAP_QUOTE_MAX_AGE_MS} and is aborted, offers nothing as of when it ended. `now` stamps
 * each quote.
 */
export function fasterOffers(query: QueryFactory, load: LoadFasterWithdrawal, now: () => number) {
  return query<[], QuotedOffer>("fasterOffer", {
    load: async (signal) => {
      const quotedAt = now()
      const quoting = new AbortController()
      const quoted = await bestEffort(
        "unknown",
        within(load(quoting.signal), "fasterOffer", { ms: SWAP_QUOTE_MAX_AGE_MS, signal }).finally(
          () => quoting.abort(),
        ),
      )
      return quoted
        ? {
            offer: fasterWithdrawalOffer(quoted),
            eta: { standardSeconds: quoted.estimate.standardEtaSeconds },
            quotedAt,
          }
        : { quotedAt: now() }
    },
    poll: SWAP_QUOTE_REFRESH_MS,
    stale: SWAP_QUOTE_MAX_AGE_MS,
  })()
}

export type FasterOffer = ReturnType<typeof fasterOffers>
