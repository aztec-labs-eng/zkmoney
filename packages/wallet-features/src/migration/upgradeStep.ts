import type { UpgradeStep } from "@obsidion/front-core/headless"
import { DEPOSIT_PHASE_COPY } from "../depositPhase"
import copy from "./upgradeStep.copy"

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
