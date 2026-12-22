import type { SIPADepositPhase } from "@obsidion/core/types"
import copy from "./depositPhase.copy"

interface DepositPhaseCopy {
  pill?: string
  status: string
  live?: string
}

export const DEPOSIT_PHASE_COPY: Readonly<Record<SIPADepositPhase, DepositPhaseCopy>> = copy.phase
