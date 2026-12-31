import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalOutput } from "../../core/services/bridge/withdrawalAmounts"
import {
  canExitExecutorWithdrawal,
  canRecoverRefund,
  canSelfFinalizeWithdrawal,
  isWithdrawalDelayed,
} from "../../core/services/bridge/withdrawalPhases"

/**
 * What a withdrawal's waiting and release notes read of its record: which exit its wait has opened,
 * whether it runs late, and what its released funds are swapped to. The notes keep the words.
 */
export interface WithdrawalWait {
  /** The user may send the release no relayer has sent. */
  selfFinalize: boolean
  /** The user may send the `MultiStepExecutor` release no relayer has sent, or take it as DAI. */
  executorExit: boolean
  /** The user may recover what the bridge refunded. */
  recoverRefund: boolean
  /** It is taking longer than usual. */
  delayed: boolean
  /** It has ended. */
  ended: boolean
  /** What the released funds are swapped to before they reach the recipient. */
  output: WithdrawalRecord["swapOutput"]
}

/** `now` is the page clock's time, ms epoch, which each read's deadline is measured against. */
export function withdrawalWait(record: WithdrawalRecord, now: number): WithdrawalWait {
  return {
    selfFinalize: canSelfFinalizeWithdrawal(record, now),
    executorExit: canExitExecutorWithdrawal(record, now),
    recoverRefund: canRecoverRefund(record),
    delayed: isWithdrawalDelayed(record, now),
    ended: WITHDRAWAL_TERMINAL_PHASES.has(record.phase),
    output: withdrawalOutput(record),
  }
}
