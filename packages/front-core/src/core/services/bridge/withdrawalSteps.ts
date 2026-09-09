/**
 * The rungs a withdrawal climbs, one per phase, in order. One table so every
 * presenter — mobile's tx-detail ladder, the web detail sheet — names the same
 * steps and advances them on the same phase transitions.
 */

import type { WithdrawalPhase } from "./types"

export interface WithdrawalStep {
  /** Phase whose completion this rung represents. */
  phase: WithdrawalPhase
  label: string
}

export const WITHDRAWAL_STEPS: readonly WithdrawalStep[] = [
  { phase: "submitting", label: "L2 submitted" },
  { phase: "l2_mined", label: "L2 confirmed" },
  { phase: "awaiting_proven", label: "Proven" },
  { phase: "finalizing_l1", label: "L1 finalized" },
  { phase: "done", label: "Completed" },
]

/**
 * Index of the rung currently in progress. `done` and `recovered` return past the last rung —
 * every rung is complete. `failed` parks at the proving rung: the record keeps no marker of how
 * far it actually got before it died. A swap waiting on its escrow (`swapping`, `recoverable`) is
 * released on L1 and working on the last rung.
 */
export function withdrawalStepIndex(phase: WithdrawalPhase): number {
  if (phase === "done" || phase === "recovered") return WITHDRAWAL_STEPS.length
  if (phase === "swapping" || phase === "recoverable") return WITHDRAWAL_STEPS.length - 1
  if (phase === "failed") return 2
  const index = WITHDRAWAL_STEPS.findIndex((step) => step.phase === phase)
  return index === -1 ? 0 : index
}
