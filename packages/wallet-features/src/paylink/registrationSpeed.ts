import type { RegistrationSchedule } from "@obsidion/core/types"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "../withdraw/withdrawalSpeed"

export interface SpeedDecision {
  tip: bigint
  speed: WithdrawalSpeed
  withdrawalFee?: bigint
  picks: number
}

export const afterGate = (noted: SpeedDecision | undefined, shown: SpeedDecision | undefined) =>
  shown && shown.picks !== noted?.picks ? shown : noted

export function selectShownDecision({
  active,
  schedule,
  loading,
  offer,
  noteAmount,
  proverTip,
  speed,
  withdrawalFee,
  picks,
}: {
  active: boolean
  schedule?: RegistrationSchedule
  loading: boolean
  offer?: FasterWithdrawal
  noteAmount?: bigint
  proverTip: bigint
  speed: WithdrawalSpeed
  withdrawalFee?: bigint
  picks: number
}): SpeedDecision | undefined {
  const unread = !schedule || loading || (offer !== undefined && noteAmount === undefined)
  return active && !unread ? { tip: proverTip, speed, withdrawalFee, picks } : undefined
}
