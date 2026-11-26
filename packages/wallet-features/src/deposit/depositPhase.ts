import type { SIPADepositPhase } from "@obsidion/core/types"
import copy from "./depositPhase.copy"

interface DepositPhaseCopy {
  /** Activity pill. Undefined where the row carries no status. */
  pill?: string
  /** Detail sheet status line. */
  status: string
  /** Live notification row, after the amount. Undefined where no live row is shown. */
  live?: string
}

/**
 * Each deposit phase's words, by the surface that shows them. Read it at front-core's
 * `shownSipaPhase`, so an address nobody has sent to yet awaits funds whatever its phase.
 */
export const DEPOSIT_PHASE_COPY: Readonly<Record<SIPADepositPhase, DepositPhaseCopy>> = copy.phase
