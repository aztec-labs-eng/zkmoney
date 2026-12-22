import type { WithdrawalPhase } from "@obsidion/front-core/headless"
import copy from "./withdrawalPhase.copy"

interface WithdrawalPhaseCopy {
  pill?: string
  status: string
  proving?: string
  live?: string
}

export const WITHDRAWAL_PHASE_COPY: Readonly<Record<WithdrawalPhase, WithdrawalPhaseCopy>> =
  copy.phase
