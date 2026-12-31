/**
 * What to tell someone whose withdrawal didn't pay out. Its route on the `MultiStepExecutor` can't
 * run right now, so the release reverts and taking it as DAI is the exit that is left. Or its
 * bridge refunded an escrow, which the user recovers.
 */
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./unswappableCopy.copy"

/** What a swapped withdrawal pays its recipient, its gas share's ETH included. */
export function payoutTokens(record: WithdrawalRecord): string {
  const payout = record.stablecoinPayout
  const output = String(record.swapOutput ?? payout?.output ?? "DAI")
  return payout?.daiForGas ? fmt(copy.withGasShare, { output }) : output
}

export function unswappableCopy(record: WithdrawalRecord): string {
  if (record.stablecoinPayout) {
    return fmt(copy.payoutBelowMinimum, { output: payoutTokens(record) })
  }
  if (record.bridgeOut) {
    return `The bridge to ${
      record.bridgeOut.chainName
    } can't complete right now: the conversion to ${
      record.swapOutput ?? "the chosen asset"
    } is under its minimum, or the bridge refuses the deposit. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait.`
  }
  return "The swap into ETH can't complete right now: the price moved past this withdrawal's minimum. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait for the price to return."
}

/** The note of a bridge-out whose bridge refunded its escrow. `recoverable`: the record opens the escrow. */
export function bridgeRefundCopy(record: WithdrawalRecord, recoverable: boolean): string {
  return fmt(recoverable ? copy.refundRecoverable : copy.refundUnrecoverable, {
    chain: record.bridgeOut?.chainName ?? "",
    held: record.swapOutput ?? "",
  })
}
