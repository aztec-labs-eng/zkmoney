import { useEffect, useState } from "react"
import type { Network } from "@obsidion/core/constants"
import {
  WithdrawalSpeedupEstimator,
  type BurnDurations,
  type WithdrawalSpeedupEstimate,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { quoteWithdrawalProverTip, type ProverTipQuote } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { SWAP_QUOTE_REFRESH_MS } from "./withdrawQuote"
import { burnLanding } from "./burnTiming"
import { useSession } from "../../session/session"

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

export type LoadFasterWithdrawal = (
  node: WithdrawalSpeedupNode,
) => Promise<{ estimate: WithdrawalSpeedupEstimate; quote: ProverTipQuote }>

/** The offer one load makes; none when the tip is zero or the burn may land past the tip cutoff. */
export function fasterWithdrawalOffer({
  estimate,
  quote,
}: Awaited<ReturnType<LoadFasterWithdrawal>>): FasterWithdrawal | undefined {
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

// Keeps the proof-latency calibration across quotes.
let estimatorCache:
  | { network: Network; node: WithdrawalSpeedupNode; estimator: WithdrawalSpeedupEstimator }
  | undefined

/** One estimator per node, so the proof-latency calibration is shared across flows. */
export function speedupEstimator(
  network: Network,
  node: WithdrawalSpeedupNode,
  publicClient: PublicClient,
): WithdrawalSpeedupEstimator {
  if (estimatorCache?.network !== network || estimatorCache.node !== node) {
    estimatorCache = {
      network,
      node,
      estimator: new WithdrawalSpeedupEstimator({ node, publicClient }),
    }
  }
  return estimatorCache.estimator
}

/** The offer's reads: this device's burn timing, the burn's checkpoint and the tip for it. */
export const loadFasterWithdrawal = async (
  node: WithdrawalSpeedupNode,
  durations: BurnDurations,
): ReturnType<LoadFasterWithdrawal> => {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const publicClient = l1PublicClient(config)
  const estimate = await speedupEstimator(config.network, node, publicClient).estimate(
    await burnLanding(durations),
  )
  const quote = await quoteWithdrawalProverTip(publicClient, {
    chainId: BigInt(config.l1ChainId),
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
  })
  return { estimate, quote }
}

/** The standard ETA, in seconds from now, known whether or not a tip is offered. */
export interface WithdrawalEta {
  standardSeconds: number
}

/** The faster option, the standard ETA, and whether the first quote is still being worked out. */
export interface FasterWithdrawalState {
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  loading: boolean
}

/**
 * The faster option while `active`, re-quoted every {@link SWAP_QUOTE_REFRESH_MS}: waiting moves the burn
 * later in its epoch. No offer while loading, when the tip is zero, and once no read has answered
 * for two refreshes.
 */
export function useFasterWithdrawal({
  active,
  node,
  load,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
  answerWithinMs,
}: {
  active: boolean
  node?: WithdrawalSpeedupNode
  load?: LoadFasterWithdrawal
  refreshMs?: number
  /** Stop loading after this long without a first answer; a later answer still lands. */
  answerWithinMs?: number
}): FasterWithdrawalState {
  const { burnDurations } = useSession()
  const [offer, setOffer] = useState<FasterWithdrawal | undefined>(undefined)
  const [eta, setEta] = useState<WithdrawalEta | undefined>(undefined)
  const [answered, setAnswered] = useState(false)
  const on = active && node !== undefined

  useEffect(() => {
    setOffer(undefined)
    setEta(undefined)
    setAnswered(false)
    if (!active || !node) return
    let live = true
    let inFlight = false
    let loadedAt = Date.now()
    const run = async () => {
      if (inFlight) {
        // A read slower than two refreshes leaves an offer for a burn that would now land later.
        if (Date.now() - loadedAt > 2 * refreshMs) {
          setOffer(undefined)
          setEta(undefined)
          setAnswered(true)
        }
        return
      }
      inFlight = true
      try {
        const loaded = await (load ? load(node) : loadFasterWithdrawal(node, burnDurations))
        if (!live) return
        loadedAt = Date.now()
        setOffer(fasterWithdrawalOffer(loaded))
        setEta({ standardSeconds: loaded.estimate.standardEtaSeconds })
      } catch (e) {
        console.warn("[faster-withdrawal] offer unavailable:", e)
        // One failed refresh keeps the last offer, so the burn priced on it stays confirmable.
        if (live && Date.now() - loadedAt > 2 * refreshMs) {
          setOffer(undefined)
          setEta(undefined)
        }
      } finally {
        inFlight = false
        if (live) setAnswered(true)
      }
    }
    void run()
    const interval = window.setInterval(() => void run(), refreshMs)
    const giveUp =
      answerWithinMs === undefined
        ? undefined
        : window.setTimeout(() => live && setAnswered(true), answerWithinMs)
    return () => {
      live = false
      window.clearInterval(interval)
      window.clearTimeout(giveUp)
    }
  }, [active, node, load, burnDurations, refreshMs, answerWithinMs])

  return on ? { offer, eta, loading: !answered } : { loading: false }
}
