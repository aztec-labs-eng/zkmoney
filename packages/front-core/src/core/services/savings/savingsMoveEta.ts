import { isMoveSettled, type MoveRecord } from "../../../engine/moves/moveTransition"
import type { WithdrawalRecord } from "../bridge/types"
import { SWEEP_PICKUP_SECONDS, depositArrivalSeconds } from "../deposits/depositArrival"

export interface SavingsMoveTiming {
  grid: { l1GenesisTime: number; slotDuration: number }
  releaseSeconds: (landedAtSeconds: number) => number
}

export interface SavingsMoveEta {
  seconds: number
  remaining: boolean
}

const remainingOr = (seconds: number): SavingsMoveEta | undefined =>
  seconds > 0 ? { seconds, remaining: true } : undefined

export function savingsMoveEta(
  move: Pick<MoveRecord, "phase" | "deposit" | "startTime">,
  burn: Pick<WithdrawalRecord, "phase" | "startTime" | "phaseEnteredAt" | "endTime"> | undefined,
  timing: SavingsMoveTiming,
  nowMs: number,
): SavingsMoveEta | undefined {
  if (isMoveSettled(move) || burn?.phase === "failed") return undefined
  const now = nowMs / 1000
  const arrival = (fromSeconds: number, sweepSeconds?: number) =>
    depositArrivalSeconds({ nowSeconds: fromSeconds, ...timing.grid, sweepSeconds })
  const entered = (burn?.phaseEnteredAt ?? burn?.startTime ?? move.startTime) / 1000
  switch (burn?.phase) {
    case "submitting": {
      const release = timing.releaseSeconds(now)
      return { seconds: release + arrival(now + release), remaining: false }
    }
    case "l2_mined":
    case "awaiting_proven": {
      const releaseAt = entered + timing.releaseSeconds(entered)
      return remainingOr(releaseAt + arrival(releaseAt) - now)
    }
    case "finalizing_l1": {
      const releaseAt = entered + SWEEP_PICKUP_SECONDS
      return remainingOr(releaseAt + arrival(releaseAt) - now)
    }
    default: {
      if (move.deposit) return { seconds: arrival(now, 0), remaining: false }
      const releasedAt = (burn?.endTime ?? burn?.phaseEnteredAt ?? move.startTime) / 1000
      return remainingOr(releasedAt + arrival(releasedAt) - now)
    }
  }
}
