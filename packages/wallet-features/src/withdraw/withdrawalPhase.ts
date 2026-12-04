import type { WithdrawalPhase } from "@obsidion/front-core/headless"
import copy from "./withdrawalPhase.copy"

interface WithdrawalPhaseCopy {
  /** Activity pill. Undefined where the row carries no status. */
  pill?: string
  /** Detail sheet status line. */
  status: string
  /** The status line while the device still proves it, before the burn has a hash. */
  proving?: string
  /** Live notification row, after the amount. Undefined where no live row is shown. */
  live?: string
}

/** Each withdrawal phase's words, by the surface that shows them. */
export const WITHDRAWAL_PHASE_COPY: Readonly<Record<WithdrawalPhase, WithdrawalPhaseCopy>> =
  copy.phase
