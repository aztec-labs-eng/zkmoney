import type { ObsidionWallet } from "@obsidion/sdk"
import {
  estimateWithdrawalSpeedup,
  type WithdrawalSpeedupEstimator,
} from "../../core/services/bridge/withdrawalSpeedup"
import { savingsMoveEta, type SavingsMoveTiming } from "../../core/services/savings/savingsMoveEta"
import { loadArrivalGrid } from "../deposits/arrivalGrid"
import type { QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

const LANDED = { expected: 0, earliest: 0, latest: 0 }

type TimingPage = {
  wallet: Service<ObsidionWallet>
  speedupEstimator: Service<WithdrawalSpeedupEstimator>
}

async function loadTiming(
  { node }: ObsidionWallet,
  estimator: WithdrawalSpeedupEstimator,
): Promise<SavingsMoveTiming> {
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

export const savingsMoveTimings = (query: QueryFactory, needs: TimingPage) =>
  query<[], SavingsMoveTiming, TimingPage>("savingsMoveTiming", {
    needs,
    load: (_signal, { wallet, speedupEstimator }) => loadTiming(wallet, speedupEstimator),
  })

export type SavingsMoveTimings = ReturnType<typeof savingsMoveTimings>

export const moveNowEta = (timing: SavingsMoveTiming, nowMs: number) =>
  savingsMoveEta(
    { phase: "burning", startTime: nowMs },
    { phase: "submitting", startTime: nowMs },
    timing,
    nowMs,
  )
