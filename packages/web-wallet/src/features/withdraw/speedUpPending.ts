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

/** The fields a commitment is read off; `record` is the waiting withdrawal, `all` the whole store. */
export type SpeedUpRecord = Pick<
  WithdrawalRecord,
  "localId" | "proverTip" | "startTime" | "startTimeEstimated"
>
export type SpeedUpSibling = Pick<WithdrawalRecord, "speedUpOf" | "proverTip" | "phase">

/**
 * What this withdrawal has already put into its epoch, and whether a speed-up burn is still out.
 *
 * The relayer adds up the tips of every claim its partial proof captures, so what decides whether
 * another tip buys anything is the total committed, not whether any single burn carried one. The
 * burn's own tip counts, as does each speed-up burn sent for it that has not failed.
 *
 * Read off the burns rather than the parent's `speedUpTip`, which is only stamped once a speed-up
 * burn mines and so lags one burn behind. That field stays the figure the fee row displays.
 */
export function speedUpCommitment(
  record: Pick<WithdrawalRecord, "localId" | "proverTip">,
  all: readonly SpeedUpSibling[],
): { committed: bigint; inFlight: boolean } {
  const tip = (r: { proverTip?: string }) => (r.proverTip != null ? BigInt(r.proverTip) : 0n)
  // A failed burn spent nothing. Everything else is money the epoch either has seen or will.
  const live = all.filter((r) => r.speedUpOf === record.localId && r.phase !== "failed")
  return {
    committed: tip(record) + live.reduce((sum, r) => sum + tip(r), 0n),
    // Pre-mine: where it lands is still open, and that moves what the proof costs.
    inFlight: live.some((r) => r.phase === "submitting"),
  }
}

/**
 * The offer a speed-up burn makes for `record`, or undefined when one buys nothing: a speed-up
 * burn is still in flight, the burn's epoch has passed, the new burn's landing window leaves it,
 * the window reaches past the tip cutoff, the saving is too small, or the epoch is already paid
 * for.
 *
 * Where a tip is owed but some has been paid, the offer is the shortfall. The ETAs are unchanged
 * by that: a tip under the relayer's threshold buys no early proof, so the withdrawal is still on
 * the standard path and the saving is the whole of it.
 */
export async function loadSpeedUpOffer(
  node: WithdrawalSpeedupNode,
  record: SpeedUpRecord,
  all: readonly SpeedUpSibling[] = [],
): Promise<FasterWithdrawal | undefined> {
  const { committed, inFlight } = speedUpCommitment(record, all)
  if (inFlight) return undefined
  const constants = await node.getL1Constants()
  const epoch = pendingBurnEpoch(constants, record)
  if (epoch === undefined) return undefined
  if (!speedsUpEpoch(constants, epoch, Date.now() / 1000, await burnLanding())) return undefined
  const offer = fasterWithdrawalOffer(await loadFasterWithdrawal(node))
  if (!offer || !fasterIsWorthIt(offer)) return undefined
  const owed = offer.proverTip - committed
  return owed > 0n ? { ...offer, proverTip: owed } : undefined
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
  siblings,
  load = loadSpeedUpOffer,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
}: {
  active: boolean
  node?: WithdrawalSpeedupNode
  record: SpeedUpRecord
  /** Read fresh each quote, so a speed-up burn sent since the last one is seen. */
  siblings: () => readonly SpeedUpSibling[]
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
        const loaded = await load(node, record, siblings())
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
  }, [active, node, record, siblings, load, refreshMs])

  return on ? { offer, loading: !answered } : { loading: false }
}
