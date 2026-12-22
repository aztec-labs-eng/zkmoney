import { escrowLeg, isBridgeRefund } from "../../core/services/bridge/escrowLeg"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalOutput } from "../../core/services/bridge/withdrawalAmounts"
import {
  canExitExecutorWithdrawal,
  canRecoverStablecoinPayout,
  canSelfExecuteSwap,
  canSelfFinalizeWithdrawal,
  isWithdrawalDelayed,
} from "../../core/services/bridge/withdrawalPhases"

export interface WithdrawalWait {
  selfFinalize: boolean
  recoverStablecoin: boolean
  executorExit: boolean
  selfSwap: boolean
  delayed: boolean
  ended: boolean
  output: WithdrawalRecord["swapOutput"]
  bridgeRefund: boolean
  recoverable: boolean
}

export function withdrawalWait(record: WithdrawalRecord, now: number): WithdrawalWait {
  return {
    selfFinalize: canSelfFinalizeWithdrawal(record, now),
    recoverStablecoin: canRecoverStablecoinPayout(record, now),
    executorExit: canExitExecutorWithdrawal(record, now),
    selfSwap: canSelfExecuteSwap(record, now),
    delayed: isWithdrawalDelayed(record, now),
    ended: WITHDRAWAL_TERMINAL_PHASES.has(record.phase),
    output: withdrawalOutput(record),
    bridgeRefund: isBridgeRefund(record),
    recoverable: !!escrowLeg(record),
  }
}
