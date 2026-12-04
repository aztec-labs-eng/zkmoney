/** A ticket registration's speed: what a tap commits, and which decision a ceremony gate keeps. */
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "../withdraw/withdrawalSpeed"

/** A tap's commit: the tip, its speed, and the withdrawal fee the split was priced with. */
export interface SpeedDecision {
  tip: bigint
  speed: WithdrawalSpeed
  withdrawalFee?: bigint
  /** How many speeds the user had picked when this decision showed. */
  picks: number
}

/**
 * The decision once a ceremony gate resolves. A gate can resolve with no tap, after its own probes,
 * so only a speed the user picked while it was open replaces the one the tap noted.
 */
export const afterGate = (noted: SpeedDecision | undefined, shown: SpeedDecision | undefined) =>
  shown && shown.picks !== noted?.picks ? shown : noted

/**
 * What a split surface shows while `active`, as a tap commits it: undefined until the schedule, the
 * first quote and, with an offer, the note have read. `proverTip` is the tip the choice burns.
 */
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
  /** The first quote is still out. */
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
