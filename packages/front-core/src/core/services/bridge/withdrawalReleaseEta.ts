import { SWEEP_PICKUP_SECONDS } from "../deposits/depositArrival"
import type { WithdrawalRecord } from "./types"

export interface WithdrawalReleaseEta {
  seconds: number
  remaining: boolean
}

const remainingOr = (seconds: number): WithdrawalReleaseEta | undefined =>
  seconds > 0 ? { seconds, remaining: true } : undefined

export function withdrawalReleaseEta(
  record: Pick<
    WithdrawalRecord,
    "phase" | "l2TxHash" | "startTime" | "phaseEnteredAt" | "minedAt" | "reorgEpoch"
  >,
  releaseSeconds: (landedAtSeconds: number) => number,
  nowMs: number,
): WithdrawalReleaseEta | undefined {
  const now = nowMs / 1000
  switch (record.phase) {
    case "submitting":
      return record.l2TxHash
        ? { seconds: releaseSeconds(now) + SWEEP_PICKUP_SECONDS, remaining: false }
        : undefined
    case "l2_mined":
    case "awaiting_proven": {
      const landedMs = record.reorgEpoch ? record.phaseEnteredAt : record.minedAt
      const landed = (landedMs ?? record.phaseEnteredAt ?? record.startTime) / 1000
      return remainingOr(landed + releaseSeconds(landed) + SWEEP_PICKUP_SECONDS - now)
    }
    case "finalizing_l1": {
      const proven = (record.phaseEnteredAt ?? record.startTime) / 1000
      return remainingOr(proven + SWEEP_PICKUP_SECONDS - now)
    }
    default:
      return undefined
  }
}
