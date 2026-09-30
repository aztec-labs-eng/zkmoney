import { useEffect, useState } from "react"
import type { Network } from "@obsidion/core/constants"
import {
  WithdrawalSpeedupEstimator,
  type WithdrawalSpeedupEstimate,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { quoteWithdrawalProverTip, type ProverTipQuote } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { SWAP_QUOTE_REFRESH_MS } from "./withdrawQuote"

/** Seconds from confirm until the burn's checkpoint lands on L1: in-browser proving, L2 inclusion, publish. */
export const BURN_LANDS_IN_SECONDS = 180

/** A tip that saves less than this cannot be chosen. */
export const FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS = 60

/** The faster option: its tip and both ETAs, in seconds from now. */
export interface FasterWithdrawal {
  proverTip: bigint
  standardEtaSeconds: number
  tippedEtaSeconds: number
}

export type LoadFasterWithdrawal = (
  node: WithdrawalSpeedupNode,
) => Promise<{ estimate: WithdrawalSpeedupEstimate; quote: ProverTipQuote }>

// Keeps the proof-latency calibration across quotes.
let estimatorCache:
  | { network: Network; node: WithdrawalSpeedupNode; estimator: WithdrawalSpeedupEstimator }
  | undefined

function speedupEstimator(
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

export const loadFasterWithdrawal: LoadFasterWithdrawal = async (node) => {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const publicClient = l1PublicClient(config)
  const estimate = await speedupEstimator(config.network, node, publicClient).estimate(
    BURN_LANDS_IN_SECONDS,
  )
  const quote = await quoteWithdrawalProverTip(publicClient, {
    chainId: BigInt(config.l1ChainId),
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
  })
  return { estimate, quote }
}

/**
 * The faster option while `active`, re-quoted every {@link SWAP_QUOTE_REFRESH_MS}: waiting moves the burn
 * later in its epoch. Undefined while loading, when a read fails, and when the tip is zero.
 */
export function useFasterWithdrawal({
  active,
  node,
  load = loadFasterWithdrawal,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
}: {
  active: boolean
  node?: WithdrawalSpeedupNode
  load?: LoadFasterWithdrawal
  refreshMs?: number
}): FasterWithdrawal | undefined {
  const [offer, setOffer] = useState<FasterWithdrawal | undefined>(undefined)
  const on = active && node !== undefined

  useEffect(() => {
    setOffer(undefined)
    if (!active || !node) return
    let live = true
    let inFlight = false
    const run = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const { estimate, quote } = await load(node)
        if (!live) return
        setOffer(
          quote.proverTip > 0n
            ? {
                proverTip: quote.proverTip,
                standardEtaSeconds: estimate.standardEtaSeconds,
                tippedEtaSeconds: estimate.tippedEtaSeconds,
              }
            : undefined,
        )
      } catch {
        if (live) setOffer(undefined)
      } finally {
        inFlight = false
      }
    }
    void run()
    const interval = window.setInterval(() => void run(), refreshMs)
    return () => {
      live = false
      window.clearInterval(interval)
    }
  }, [active, node, load, refreshMs])

  return on ? offer : undefined
}
