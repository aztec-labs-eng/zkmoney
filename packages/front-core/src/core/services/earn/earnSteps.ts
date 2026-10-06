/**
 * The rungs an Earn move climbs, in order, one ladder per kind so every presenter names the same
 * steps and advances them on the same phases. The labels after the first are the `earnPhaseCopy`
 * status of the phase each rung represents: everything between the burn and Ethereum's release is
 * one rung, as `withdrawalSteps` has it.
 */
import type { EarnMoveKind, EarnMovePhase } from "./types"

export interface EarnStep {
  /** Phase whose completion this rung represents. */
  phase: EarnMovePhase
  label: string
}

const SENT: EarnStep = { phase: "submitting", label: "Sent on Aztec" }
const RELEASING: EarnStep = { phase: "finalizing_l1", label: "Releasing to Ethereum" }
const CONVERTING_TO_SAVINGS: EarnStep = { phase: "executingEscrow", label: "Converting to savings" }
const CONVERTING_TO_DAI: EarnStep = { phase: "executingEscrow", label: "Returning to Home" }
const ADDED: EarnStep = { phase: "claimed", label: "Added to Earn" }
const BACK_IN_HOME: EarnStep = { phase: "claimed", label: "Back in Home" }
const PAID: EarnStep = { phase: "paid", label: "Paid" }

const LADDERS: Readonly<Record<EarnMoveKind, readonly EarnStep[]>> = {
  "stake": [SENT, RELEASING, CONVERTING_TO_SAVINGS, ADDED],
  "exit-l2": [SENT, RELEASING, CONVERTING_TO_DAI, BACK_IN_HOME],
  "exit-l1": [SENT, RELEASING, PAID],
}

/** The ladder for a kind: four rungs through a conversion, three for a payout on Ethereum. */
export function earnSteps(kind: EarnMoveKind): readonly EarnStep[] {
  return LADDERS[kind]
}

/**
 * Index of the rung currently in progress. `claimed`, `paid` and `recovered` return past the last
 * rung: every rung is complete. `failed` parks on the releasing rung, as `withdrawalStepIndex`
 * does: the record keeps no marker of how far it actually got before it died. `recoverable` sits
 * on the conversion rung, where the funds are held on Ethereum.
 */
export function earnStepIndex(kind: EarnMoveKind, phase: EarnMovePhase): number {
  const steps = earnSteps(kind)
  switch (phase) {
    case "claimed":
    case "paid":
    case "recovered":
      return steps.length
    case "pendingClaim":
      return steps.length - 1
    case "released":
    case "executingEscrow":
    case "recoverable":
      return steps.length - 2
    case "l2_mined":
    case "awaiting_proven":
    case "finalizing_l1":
    case "failed":
      return 1
    case "submitting":
      return 0
  }
}
