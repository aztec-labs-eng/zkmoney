/**
 * What to tell someone whose withdrawal escrow holds funds its run cannot deliver. A swap escrow
 * refuses a fill below its slippage floor and an ETH recipient that rejects ETH; which one it is
 * cannot be read off the record, so the copy names both and ends on the exit that is left. A
 * bridge-out whose bridge refunded holds the refund instead. A swapped payout holds no escrow: the
 * release itself waits. A route on the multi-step executor holds none either, and its release reverts.
 */
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { coinFigure } from "../format"

/** What front-core's `isBridgeRefund` and `escrowLeg` read off a stuck escrow's record. */
export interface StuckEscrow {
  bridgeRefund: boolean
  /** The record holds the leg a recovery needs. */
  recoverable: boolean
}

/** The token a stuck escrow holds, as the exit names it. */
export const escrowHeldSymbol = (
  record: WithdrawalRecord,
  { bridgeRefund }: Pick<StuckEscrow, "bridgeRefund">,
): string => (bridgeRefund ? record.swapOutput ?? "DAI" : "DAI")

/** `atomic` base units of the token a stuck escrow holds, as the exit shows them. */
export const escrowHeldFigure = (
  record: WithdrawalRecord,
  escrow: Pick<StuckEscrow, "bridgeRefund">,
  atomic: bigint,
  decimals: number,
): string => coinFigure(atomic, decimals, escrowHeldSymbol(record, escrow))

/** What a swapped withdrawal pays its recipient, its gas share's ETH included. */
export function payoutTokens(record: WithdrawalRecord): string {
  const payout = record.stablecoinPayout
  const output = String(record.swapOutput ?? payout?.output ?? "DAI")
  return payout?.daiForGas ? `${output} and ETH` : output
}

export function unswappableCopy(record: WithdrawalRecord, escrow: StuckEscrow): string {
  const payout = record.stablecoinPayout
  if (payout?.output === "DAI" && !payout.executor) {
    return "This withdrawal hasn't been released: the ETH price may be out of date, or no relayer has released it yet. You can take it as DAI without the ETH for network fees, sent to an Ethereum address of your choice, or wait."
  }
  if (payout?.executor) {
    return `The payout in ${payoutTokens(
      record,
    )} can't complete right now: a price moved past this withdrawal's minimum. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait for the price to return.`
  }
  if (record.executorSwap) {
    return "The swap into ETH can't complete right now: the price moved past this withdrawal's minimum. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait for the price to return."
  }
  if (record.bridgeOut?.executor) {
    return `The bridge to ${
      record.bridgeOut.chainName
    } can't complete right now: the conversion to ${
      record.swapOutput ?? "the chosen asset"
    } is under its minimum, or the bridge refuses the deposit. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait.`
  }
  const output = payout?.output
  if (output) {
    return `The swap into ${output} hasn't paid out: the swap may be under its minimum, or no relayer has released it yet. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait.`
  }
  const held = escrowHeldSymbol(record, escrow)
  const refund = escrow.bridgeRefund ? record.bridgeOut : undefined
  const cause = refund
    ? `The move to ${refund.chainName} couldn't complete and returned the ${held} to the escrow.`
    : record.swapOutput === "ETH"
    ? "The swap into ETH can't complete right now: the pool price is outside the escrow's limit, or the recipient address can't receive ETH."
    : `The swap into ${
        record.swapOutput ?? "the chosen token"
      } can't complete right now: the pool price is outside the escrow's limit.`
  const exit = !escrow.recoverable
    ? `The ${held} is safe in the escrow, but recovering it needs details this wallet didn't store.`
    : refund
    ? `The ${held} is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice.`
    : "The DAI is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice, or wait for the price to return."
  return `${cause} ${exit}`
}
