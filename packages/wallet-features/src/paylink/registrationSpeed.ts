/** A ticket registration's speed: what a tap commits, and which decision a ceremony gate keeps. */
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
