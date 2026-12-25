import { escrowLeg, isBridgeRefund } from "../../core/services/bridge/escrowLeg"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalOutput } from "../../core/services/bridge/withdrawalAmounts"
import { withdrawalMessages, type WithdrawalMessage } from "./withdrawalMessage"
import {
  canRecoverStablecoinPayout,
  canSelfExecuteSwap,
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
  /** The user may take the swapped payout no relayer has released as DAI. */
  recoverStablecoin: boolean
  /** The user may run the swap no relayer has run. */
  selfSwap: boolean
  /** It is taking longer than usual. */
  delayed: boolean
  /** It has ended. */
  ended: boolean
  /** What the released funds are swapped to before they reach the recipient. */
  output: WithdrawalRecord["swapOutput"]
  /** What its escrow holds is a bridge's refund. */
  bridgeRefund: boolean
  /** The record holds the leg a recovery needs. */
  recoverable: boolean
  /** All it waits for is a release the user sent, whose receipt says it succeeded. */
  releaseSent: boolean
}

/** The user sent its release, and the receipt says it succeeded. */
export const userReleaseSucceeded = (message: WithdrawalMessage): boolean =>
  message.manualRelease?.state === "succeeded"

/** `now` is the page clock's time, ms epoch, which each read's deadline is measured against. */
export function withdrawalWait(record: WithdrawalRecord, now: number): WithdrawalWait {
  const messages = withdrawalMessages(record)
  return {
    selfFinalize: canSelfFinalizeWithdrawal(record, now),
    recoverStablecoin: canRecoverStablecoinPayout(record, now),
    selfSwap: canSelfExecuteSwap(record, now),
    delayed: isWithdrawalDelayed(record, now),
    ended: WITHDRAWAL_TERMINAL_PHASES.has(record.phase),
    output: withdrawalOutput(record),
    bridgeRefund: isBridgeRefund(record),
    recoverable: !!escrowLeg(record),
    releaseSent:
      messages.some(userReleaseSucceeded) &&
      messages.every((m) => m.released || userReleaseSucceeded(m)),
  }
}
