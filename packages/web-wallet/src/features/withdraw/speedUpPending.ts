/**
 * The speed-up a withdrawal can still buy after it has been sent.
 *
 * The tip on a sent burn cannot be raised: the portal hashes it into the L2→L1 message. A tip on a
 * later burn in the same epoch works instead, because a partial proof covers that epoch's prefix
 * from its first checkpoint and so pulls the earlier burn in with it.
 */
import { useEffect, useState } from "react"
import {
  burnPosition,
  speedsUpEpoch,
  type SpeedupRollupConstants,
  type WithdrawalRecord,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { burnLanding } from "./burnTiming"
import {
  fasterIsWorthIt,
  fasterWithdrawalOffer,
  loadFasterWithdrawal,
  type FasterWithdrawal,
} from "./useFasterWithdrawal"
import { SWAP_QUOTE_REFRESH_MS } from "./withdrawQuote"

/**
 * The epoch the record's burn landed in, from when it was first seen mined.
 *
 * Undefined where that time is not the burn's: a rebuilt record's `startTime` is the rebuild's
 * clock, which would name the wrong epoch and buy a tip that speeds nothing up.
 */
export function pendingBurnEpoch(
  constants: SpeedupRollupConstants,
  record: Pick<WithdrawalRecord, "startTime" | "startTimeEstimated">,
): ReturnType<typeof burnPosition>["epoch"] | undefined {
  if (record.startTimeEstimated) return undefined
  return burnPosition(constants, record.startTime / 1000).epoch
}

/**
 * The offer a speed-up burn makes for `record`, or undefined when one buys nothing: the burn's
 * epoch has passed, the new burn's landing window leaves it, the window reaches past the tip
 * cutoff, or the saving is too small to be worth paying for.
 */
export async function loadSpeedUpOffer(
  node: WithdrawalSpeedupNode,
  record: Pick<WithdrawalRecord, "startTime" | "startTimeEstimated">,
): Promise<FasterWithdrawal | undefined> {
  const constants = await node.getL1Constants()
  const epoch = pendingBurnEpoch(constants, record)
  if (epoch === undefined) return undefined
  if (!speedsUpEpoch(constants, epoch, Date.now() / 1000, await burnLanding())) return undefined
  const offer = fasterWithdrawalOffer(await loadFasterWithdrawal(node))
  return offer && fasterIsWorthIt(offer) ? offer : undefined
}

export interface SpeedUpState {
  offer?: FasterWithdrawal
  loading: boolean
}

/**
 * The live speed-up offer for a pending withdrawal, re-quoted on the swap quote's cadence: waiting
 * moves the speed-up burn later in the epoch, and out of it entirely once the epoch ends.
 */
export function useSpeedUpOffer({
  active,
  node,
  record,
  load = loadSpeedUpOffer,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
}: {
  active: boolean
  node?: WithdrawalSpeedupNode
  record: Pick<WithdrawalRecord, "startTime" | "startTimeEstimated">
  load?: typeof loadSpeedUpOffer
  refreshMs?: number
}): SpeedUpState {
  const [offer, setOffer] = useState<FasterWithdrawal | undefined>(undefined)
  const [answered, setAnswered] = useState(false)
  const on = active && node !== undefined

  useEffect(() => {
    setOffer(undefined)
    setAnswered(false)
    if (!active || !node) return
    let live = true
    const run = async () => {
      try {
        const loaded = await load(node, record)
        if (live) setOffer(loaded)
      } catch {
        // A failed read withdraws the offer rather than showing a stale price.
        if (live) setOffer(undefined)
      } finally {
        if (live) setAnswered(true)
      }
    }
    void run()
    const interval = window.setInterval(() => void run(), refreshMs)
    return () => {
      live = false
      window.clearInterval(interval)
    }
  }, [active, node, record, load, refreshMs])

  return on ? { offer, loading: !answered } : { loading: false }
}
