import { useEffect, useState } from "react"
import {
  readyValue,
  WithdrawalSpeedupEstimator,
  type BurnDurations,
  type WithdrawalSpeedupEstimate,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { quoteWithdrawalProverTip, type ProverTipQuote } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { l1PublicClient } from "../../config/oxideTuple"
import { SWAP_QUOTE_REFRESH_MS } from "./withdrawQuote"
import { burnLanding } from "./burnTiming"
import { useSession, type Session } from "../../session/session"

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

/** The page's estimators, which keep the proof-latency calibration across quotes. */
export type SpeedupEstimators = WeakMap<WithdrawalSpeedupNode, WithdrawalSpeedupEstimator>

/** One estimator per node, so the proof-latency calibration is shared across flows. */
export function speedupEstimator(
  { speedupEstimators }: Pick<Session["page"], "speedupEstimators">,
  node: WithdrawalSpeedupNode,
  publicClient: PublicClient,
): WithdrawalSpeedupEstimator {
  let estimator = speedupEstimators.get(node)
  if (!estimator) {
    estimator = new WithdrawalSpeedupEstimator({ node, publicClient })
    speedupEstimators.set(node, estimator)
  }
  return estimator
}

/** The offer's reads: this device's burn timing, the burn's checkpoint and the tip for it. */
export const loadFasterWithdrawal = async (
  node: WithdrawalSpeedupNode,
  durations: BurnDurations,
  page: Pick<Session["page"], "config" | "chain" | "speedupEstimators">,
): ReturnType<LoadFasterWithdrawal> => {
  const { config, chain } = page
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const tuple = await readyValue(chain.oxideTuple)
  const publicClient = l1PublicClient(config)
  const estimate = await speedupEstimator(page, node, publicClient).estimate(
    await burnLanding(durations),
  )
  const quote = await quoteWithdrawalProverTip(publicClient, {
    chainId: BigInt(config.l1ChainId),
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
  })
  return { estimate, quote }
}

/** The faster option, and whether its first quote is still being worked out. */
export interface FasterWithdrawalState {
  offer?: FasterWithdrawal
  loading: boolean
}

/**
 * The faster option while `active`, re-quoted every {@link SWAP_QUOTE_REFRESH_MS}: waiting moves the burn
 * later in its epoch. No offer while loading, when a read fails, and when the tip is zero.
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
  const { burnDurations, page } = useSession()
  const [offer, setOffer] = useState<FasterWithdrawal | undefined>(undefined)
  const [answered, setAnswered] = useState(false)
  const on = active && node !== undefined

  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    setOffer(undefined)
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
          setAnswered(true)
        }
        return
      }
      inFlight = true
      try {
        const loaded = await (load ? load(node) : loadFasterWithdrawal(node, burnDurations, page))
        if (!live) return
        loadedAt = Date.now()
        setOffer(fasterWithdrawalOffer(loaded))
      } catch {
        if (live) setOffer(undefined)
      } finally {
        inFlight = false
        if (live) setAnswered(true)
      }
    }
    void run()
    // eslint-disable-next-line local/timer-in-view -- ZKM-1806
    const interval = window.setInterval(() => void run(), refreshMs)
    const giveUp =
      answerWithinMs === undefined
        ? undefined
        : // eslint-disable-next-line local/timer-in-view -- ZKM-1806
          window.setTimeout(() => live && setAnswered(true), answerWithinMs)
    return () => {
      live = false
      window.clearInterval(interval)
      window.clearTimeout(giveUp)
    }
  }, [active, node, load, burnDurations, page, refreshMs, answerWithinMs])

  return on ? { offer, loading: !answered } : { loading: false }
}
