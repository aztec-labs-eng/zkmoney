/**
 * What a move's time note is built from: the slot grid the deposit screen reads, and
 * the release ETA the withdrawal flow's estimator gives for a burn landing at a given time.
 */
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  estimateWithdrawalSpeedup,
  type WithdrawalSpeedupEstimator,
} from "../../core/services/bridge/withdrawalSpeedup"
import { savingsMoveEta, type SavingsMoveTiming } from "../../core/services/savings/savingsMoveEta"
import { loadArrivalGrid } from "../deposits/arrivalGrid"
import type { QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

/** A burn that has landed: its release is estimated from where it sits in its epoch. */
const LANDED = { expected: 0, earliest: 0, latest: 0 }

/** The page's wallet and its speedup estimator over that wallet's node. */
type TimingPage = {
  wallet: Service<ObsidionWallet>
  speedupEstimator: Service<WithdrawalSpeedupEstimator>
}

async function loadTiming(page: TimingPage, signal: AbortSignal): Promise<SavingsMoveTiming> {
  const [{ node }, estimator] = await Promise.all([
    page.wallet.ready(signal),
    page.speedupEstimator.ready(signal),
  ])
  const [grid, constants, calibration] = await Promise.all([
    loadArrivalGrid(node),
    node.getL1Constants(),
    estimator.calibrate(),
  ])
  return {
    grid,
    releaseSeconds: (landedAtSeconds: number) =>
      estimateWithdrawalSpeedup({ constants, now: landedAtSeconds, landing: LANDED, calibration })
        .standardEtaSeconds,
  }
}

/** The timing every move's note shares: read once per page, and again after a failed read. */
export const savingsMoveTimings = (query: QueryFactory, page: () => TimingPage) =>
  query<[], SavingsMoveTiming>("savingsMoveTiming", {
    load: (signal) => loadTiming(page(), signal),
  })

export type SavingsMoveTimings = ReturnType<typeof savingsMoveTimings>

/** How long a move confirmed at `nowMs` takes, door to door, either way. */
export const moveNowEta = (timing: SavingsMoveTiming, nowMs: number) =>
  savingsMoveEta(
    { phase: "burning", startTime: nowMs },
    { phase: "submitting", startTime: nowMs },
    timing,
    nowMs,
  )
