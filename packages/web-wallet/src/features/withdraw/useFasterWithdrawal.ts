import { useEffect, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import {
  service,
  serviceStatus,
  useStore,
  WithdrawalSpeedupEstimator,
  type BurnDurations,
  type Service,
  type WithdrawalSpeedupEstimate,
} from "@obsidion/front-core"
import { quoteWithdrawalProverTip, type ObsidionWallet, type ProverTipQuote } from "@obsidion/sdk"
import type { Address } from "viem"
import type { WebWalletConfig } from "../../config/env"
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

export type LoadFasterWithdrawal = () => Promise<{
  estimate: WithdrawalSpeedupEstimate
  quote: ProverTipQuote
}>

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

/** The page's estimator over its wallet's node: it keeps the proof-latency calibration across flows. */
export const pageSpeedupEstimator = (
  wallet: Service<ObsidionWallet>,
  config: WebWalletConfig,
): Service<WithdrawalSpeedupEstimator> =>
  service(
    "speedupEstimator",
    { from: [wallet], retry: "manual" },
    async ([wallet]) =>
      new WithdrawalSpeedupEstimator({ node: wallet.node, publicClient: l1PublicClient(config) }),
  )

/** The offer's reads: this device's burn timing, the burn's checkpoint and the tip for it. */
export const loadFasterWithdrawal = async (
  durations: BurnDurations,
  page: Pick<Session["page"], "config" | "chain" | "speedupEstimator">,
): ReturnType<LoadFasterWithdrawal> => {
  const { config, chain } = page
  const tuple = await chain.oxideTuple.read()
  const publicClient = l1PublicClient(config)
  const estimator = await page.speedupEstimator.ready()
  const estimate = await estimator.estimate(await burnLanding(durations))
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
  load: loadOwn,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
  answerWithinMs,
}: {
  active: boolean
  /** The offer's reads; the page's stand-in, else the live ones. */
  load?: LoadFasterWithdrawal
  refreshMs?: number
  /** Stop loading after this long without a first answer; a later answer still lands. */
  answerWithinMs?: number
}): FasterWithdrawalState {
  const { burnDurations, page, wallet } = useSession()
  const load = loadOwn ?? page.loaders.fasterOffer
  const built = useStore(wallet, serviceStatus) === "ready"
  const [offer, setOffer] = useState<FasterWithdrawal | undefined>(undefined)
  const [eta, setEta] = useState<WithdrawalEta | undefined>(undefined)
  const [answered, setAnswered] = useState(false)
  // A supplied loader reads no node, so it needs no wallet.
  const on = active && (load !== undefined || built)

  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    setOffer(undefined)
    setEta(undefined)
    setAnswered(false)
    if (!on) return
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
      const reading = load ? load() : loadFasterWithdrawal(burnDurations, page)
      const loaded = await bestEffort("unknown", reading)
      inFlight = false
      if (!live) return
      setAnswered(true)
      if (loaded) {
        loadedAt = Date.now()
        setOffer(fasterWithdrawalOffer(loaded))
        setEta({ standardSeconds: loaded.estimate.standardEtaSeconds })
      } else if (Date.now() - loadedAt > 2 * refreshMs) {
        // One failed refresh keeps the last offer, so the burn priced on it stays confirmable.
        setOffer(undefined)
        setEta(undefined)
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
  }, [on, load, burnDurations, page, refreshMs, answerWithinMs])

  return on ? { offer, eta, loading: !answered } : { loading: false }
}
