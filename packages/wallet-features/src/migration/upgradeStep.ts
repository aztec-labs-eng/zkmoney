import type { UpgradeStep } from "@obsidion/front-core/headless"
import { DEPOSIT_PHASE_COPY } from "../deposit/depositPhase"
import copy from "./upgradeStep.copy"

/** Where an upgrade batch, leg or run stands, in words: a batch's own step, else its deposit's status. */
export function upgradeStepLabel(step: UpgradeStep): string {
  switch (step) {
    case "awaitingApproval":
    case "approved":
    case "releasing":
      return copy[step]
    default:
      return DEPOSIT_PHASE_COPY[step].status
  }
}
